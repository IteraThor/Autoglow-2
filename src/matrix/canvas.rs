//! The picture of one LED matrix, and text on it: the biggest letters that fit, or a scroll when none do

use super::font::{normalize, Font};

pub type Rgb = [f32; 3];

pub const WHITE: Rgb = [255.0, 255.0, 255.0];

pub fn scale(c: Rgb, k: f32) -> Rgb {
    [c[0] * k, c[1] * k, c[2] * k]
}

pub fn mix(a: Rgb, b: Rgb, k: f32) -> Rgb {
    let k = k.clamp(0.0, 1.0);
    [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]
}

/// Hue 0..1 (wraps), full saturation
pub fn hue(h: f32, v: f32) -> Rgb {
    let h = h.rem_euclid(1.0) * 6.0;
    let f = |n: f32| {
        let k = (n + h).rem_euclid(6.0);
        (1.0 - k.min(4.0 - k).clamp(0.0, 1.0)) * 255.0 * v
    };
    [f(5.0), f(3.0), f(1.0)]
}

/// "#rrggbb"
pub fn hex(s: &str) -> Option<Rgb> {
    let h = s.strip_prefix('#').filter(|h| h.len() == 6 && h.is_ascii())?;
    let p = |i: usize| u8::from_str_radix(&h[i..i + 2], 16).ok().map(|v| v as f32);
    Some([p(0)?, p(2)?, p(4)?])
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

/// A font and how many LEDs wide and high each of its dots is
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Face {
    pub font: Font,
    pub sx: i32,
    pub sy: i32,
}

impl Face {
    pub fn width(&self, text: &str) -> i32 {
        let mut w = 0;
        for c in text.chars() {
            w += self.font.glyph(c).map_or(0, |g| g.w + 1);
        }
        (w - 1).max(0) * self.sx
    }

    pub fn height(&self) -> i32 {
        self.font.height() * self.sy
    }
}

/// The face that fills the box best without crossing its edge; None when the text needs to scroll
pub fn fit(text: &str, w: i32, h: i32) -> Option<Face> {
    let mut best: Option<(f32, Face)> = None;
    for font in [Font::Classic, Font::Slim, Font::Tiny] {
        if !font.has(text) {
            continue;
        }
        for sx in 1..=12 {
            for sy in 1..=12 {
                let ratio = sy as f32 / sx as f32;
                let f = Face { font, sx, sy };
                if !(1.0..=2.0).contains(&ratio) || f.height() > h || f.width(text) > w {
                    continue;
                }
                let stretched = 1.0 - (ratio - 1.0) * 0.25;
                let score = (f.width(text) * f.height()) as f32 * stretched * if font == Font::Tiny { 0.9 } else { 1.0 };
                if best.as_ref().map_or(true, |(s, _)| score > *s) {
                    best = Some((score, f));
                }
            }
        }
    }
    best.map(|(_, f)| f)
}

/// The face for text that scrolls: as high as the box allows
pub fn tall_face(text: &str, h: i32) -> Face {
    let k = h / 7;
    if k >= 1 && Font::Classic.has(text) {
        Face { font: Font::Classic, sx: k, sy: k }
    } else {
        let k = (h / 5).max(1);
        Face { font: Font::Tiny, sx: k, sy: k }
    }
}

/// Capitals, without signs no font has
pub fn clean(text: &str) -> String {
    normalize(text).chars().filter(|c| Font::Classic.glyph(*c).is_some()).collect::<String>().trim().to_string()
}

#[derive(Clone, Debug)]
pub struct Canvas {
    pub w: i32,
    pub h: i32,
    pub px: Vec<Rgb>,
}

impl Canvas {
    pub fn new(w: i32, h: i32) -> Canvas {
        Canvas { w, h, px: vec![[0.0; 3]; (w.max(0) * h.max(0)) as usize] }
    }

    pub fn full(&self) -> Rect {
        Rect { x: 0, y: 0, w: self.w, h: self.h }
    }

    fn at(&self, x: i32, y: i32) -> Option<usize> {
        (x >= 0 && y >= 0 && x < self.w && y < self.h).then(|| (y * self.w + x) as usize)
    }

    pub fn set(&mut self, x: i32, y: i32, c: Rgb) {
        if let Some(i) = self.at(x, y) {
            self.px[i] = c;
        }
    }

    pub fn get(&self, x: i32, y: i32) -> Rgb {
        self.at(x, y).map_or([0.0; 3], |i| self.px[i])
    }

    pub fn add(&mut self, x: i32, y: i32, c: Rgb) {
        if let Some(i) = self.at(x, y) {
            for k in 0..3 {
                self.px[i][k] = (self.px[i][k] + c[k]).min(255.0);
            }
        }
    }

    /// Light at a point between LEDs, shared by the ones around it
    pub fn glow(&mut self, x: f32, y: f32, c: Rgb) {
        let (x0, y0) = (x.floor(), y.floor());
        let (fx, fy) = (x - x0, y - y0);
        for (dx, dy, k) in [(0, 0, (1.0 - fx) * (1.0 - fy)), (1, 0, fx * (1.0 - fy)), (0, 1, (1.0 - fx) * fy), (1, 1, fx * fy)] {
            self.add(x0 as i32 + dx, y0 as i32 + dy, scale(c, k));
        }
    }

    pub fn fill(&mut self, r: Rect, c: Rgb) {
        for y in r.y..r.y + r.h {
            for x in r.x..r.x + r.w {
                self.set(x, y, c);
            }
        }
    }

    pub fn dim(&mut self, k: f32) {
        for p in self.px.iter_mut() {
            *p = scale(*p, k);
        }
    }

    /// Another picture moved by (dx, dy)
    pub fn paste(&mut self, other: &Canvas, dx: i32, dy: i32) {
        for y in 0..other.h {
            for x in 0..other.w {
                self.set(x + dx, y + dy, other.px[(y * other.w + x) as usize]);
            }
        }
    }

    /// Text with its top left at (x, y), kept inside `clip`. `paint` gives each letter (its number and x)
    /// a colour and a shift down, or None to leave it out. A dark edge keeps it readable on a picture.
    pub fn text(&mut self, clip: Rect, x: i32, y: i32, text: &str, f: Face, paint: &dyn Fn(usize, i32) -> Option<(Rgb, i32)>) {
        let mut dots: Vec<(i32, i32, Rgb)> = Vec::new();
        let mut cx = x;
        for (n, ch) in text.chars().enumerate() {
            let Some(g) = f.font.glyph(ch) else { continue };
            if let Some((c, dy)) = paint(n, cx) {
                for (row, bits) in g.rows.iter().enumerate() {
                    for col in 0..g.w {
                        if bits >> (g.w - 1 - col) & 1 == 0 {
                            continue;
                        }
                        for oy in 0..f.sy {
                            for ox in 0..f.sx {
                                dots.push((cx + col * f.sx + ox, y + dy + row as i32 * f.sy + oy, c));
                            }
                        }
                    }
                }
            }
            cx += (g.w + 1) * f.sx;
        }
        let inside = |x: i32, y: i32| x >= clip.x && y >= clip.y && x < clip.x + clip.w && y < clip.y + clip.h;
        let mut edge = std::collections::HashSet::new();
        for (dx, dy, _) in &dots {
            for (ox, oy) in [(-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (1, -1), (-1, 1), (1, 1)] {
                edge.insert((dx + ox, dy + oy));
            }
        }
        for (ex, ey) in edge {
            if inside(ex, ey) {
                let c = scale(self.get(ex, ey), 0.12);
                self.set(ex, ey, c);
            }
        }
        for (dx, dy, c) in dots {
            if inside(dx, dy) {
                self.set(dx, dy, c);
            }
        }
    }

    /// Text in the middle of a box in one colour; scrolls when it does not fit. t: seconds on screen
    pub fn label(&mut self, r: Rect, text: &str, c: Rgb, t: f32) {
        let text = clean(text);
        if text.is_empty() || r.w <= 0 || r.h < 5 {
            return;
        }
        match fit(&text, r.w, r.h) {
            Some(f) => {
                let x = r.x + (r.w - f.width(&text)) / 2;
                let y = r.y + (r.h - f.height()) / 2;
                self.text(r, x, y, &text, f, &|_, _| Some((c, 0)));
            }
            None => self.scroll(r, &text, t, 0.0, &|_, _| Some((c, 0))),
        }
    }

    /// Text moving through a box from right to left, over and over; done within `within` seconds when that is set
    pub fn scroll(&mut self, r: Rect, text: &str, t: f32, within: f32, paint: &dyn Fn(usize, i32) -> Option<(Rgb, i32)>) {
        let f = tall_face(text, r.h);
        // It starts with the first letters showing, so nothing is dark for long
        let lead = r.w * 2 / 3;
        let run = (f.width(text) + lead) as f32;
        let usual = 13.0 + 5.0 * f.sx as f32;
        let speed = if within > 0.0 { usual.max(run / within).min(usual * 3.5) } else { usual };
        let x = r.x + lead - ((t * speed) % (run + r.w as f32 / 3.0)) as i32;
        let y = r.y + (r.h - f.height()) / 2;
        self.text(r, x, y, text, f, paint);
    }
}
