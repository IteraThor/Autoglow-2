//! How a matrix is wired: which LED of the chain sits at which place of the picture.
//! `corner` + `columns` cover every way a panel can be turned or hung; `zigzag` is every second line running back.
//! Bigger screens are panels in a chain, laid out in lines from the same corner.

use crate::py::*;
use serde_json::{json, Value};

/// More LEDs than one ESP32 can still refresh smoothly
pub const MAX_LEDS: i64 = 4096;
const CORNERS: [&str; 4] = ["tl", "tr", "bl", "br"];

#[derive(Clone, Debug, PartialEq)]
pub struct MatrixLayout {
    /// One panel
    pub w: i64,
    pub h: i64,
    /// Panels beside and below each other
    pub px: i64,
    pub py: i64,
    /// Where the first LED is: tl, tr, bl, br
    pub corner: String,
    pub columns: bool,
    pub zigzag: bool,
    /// Every second line of panels runs back
    pub panel_zigzag: bool,
    /// WLED has its own 2D setup: it takes the picture line by line and does the wiring itself
    pub wled2d: bool,
}

impl MatrixLayout {
    pub fn new(w: i64, h: i64) -> MatrixLayout {
        MatrixLayout { w, h, px: 1, py: 1, corner: "tl".into(), columns: false, zigzag: true, panel_zigzag: false, wled2d: false }
    }

    pub fn for_wled2d(w: i64, h: i64) -> MatrixLayout {
        MatrixLayout { zigzag: false, wled2d: true, ..MatrixLayout::new(w, h) }
    }

    pub fn width(&self) -> i64 {
        self.w * self.px
    }

    pub fn height(&self) -> i64 {
        self.h * self.py
    }

    pub fn count(&self) -> i64 {
        self.width() * self.height()
    }

    pub fn from_value(v: Option<&Value>) -> Option<MatrixLayout> {
        let o = v?.as_object()?;
        let n = |k: &str, d: i64, max: i64| clamp(safe_int(o.get(k), d), 1, max);
        let corner = get_str(o, "corner", "tl");
        let l = MatrixLayout {
            w: n("w", 16, 256),
            h: n("h", 16, 256),
            px: n("px", 1, 16),
            py: n("py", 1, 16),
            corner: if CORNERS.contains(&corner.as_str()) { corner } else { "tl".into() },
            columns: get_bool(o, "columns", false),
            zigzag: get_bool(o, "zigzag", true),
            panel_zigzag: get_bool(o, "panel_zigzag", false),
            wled2d: get_bool(o, "wled2d", false),
        };
        (l.count() <= MAX_LEDS).then_some(l)
    }

    pub fn to_value(&self) -> Value {
        json!({"w": self.w, "h": self.h, "px": self.px, "py": self.py, "corner": self.corner, "columns": self.columns,
               "zigzag": self.zigzag, "panel_zigzag": self.panel_zigzag, "wled2d": self.wled2d})
    }

    /// For every place of the picture (line by line from the top left): its LED in the chain
    pub fn map(&self) -> Vec<usize> {
        let (w, h) = (self.width(), self.height());
        let (right, bottom) = (self.corner.ends_with('r'), self.corner.starts_with('b'));
        let mut out = Vec::with_capacity((w * h) as usize);
        for y in 0..h {
            for x in 0..w {
                if self.wled2d {
                    out.push((y * w + x) as usize);
                    continue;
                }
                // Seen from the first LED's corner
                let x = if right { w - 1 - x } else { x };
                let y = if bottom { h - 1 - y } else { y };
                let (mut panel_x, panel_y) = (x / self.w, y / self.h);
                if self.panel_zigzag && panel_y % 2 == 1 {
                    panel_x = self.px - 1 - panel_x;
                }
                let (ix, iy) = (x % self.w, y % self.h);
                let (line, mut along, len) = if self.columns { (ix, iy, self.h) } else { (iy, ix, self.w) };
                if self.zigzag && line % 2 == 1 {
                    along = len - 1 - along;
                }
                out.push(((panel_y * self.px + panel_x) * self.w * self.h + line * len + along) as usize);
            }
        }
        out
    }

    /// A picture (r, g, b line by line) in the order of the LEDs
    pub fn wire(&self, picture: &[u8]) -> Vec<u8> {
        let mut out = vec![0u8; picture.len()];
        for (place, led) in self.map().into_iter().enumerate() {
            if let (Some(from), Some(to)) = (picture.get(place * 3..place * 3 + 3), out.get_mut(led * 3..led * 3 + 3)) {
                to.copy_from_slice(from);
            }
        }
        out
    }
}
