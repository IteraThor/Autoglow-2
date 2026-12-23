//! Short films that open a moment, before its words. They know the darts of the visit, so a dart flies to where
//! it really landed. Everything is drawn for the size of the panel, down to 8 LEDs high.

use super::backgrounds::{self, rnd};
use super::canvas::*;
use super::icons;
use super::picture::Moment;
use std::f32::consts::{PI, TAU};

const RED: Rgb = [255.0, 40.0, 40.0];
const AMBER: Rgb = [255.0, 170.0, 0.0];
const STEEL: Rgb = [200.0, 205.0, 215.0];

/// id, name, seconds
pub const ACTS: [(&str, &str, f32); 28] = [
    ("none", "None", 0.0),
    ("landed", "Zoom to the dart", 2.0),
    ("segment", "Field lights up", 1.6),
    ("three", "Three darts land", 2.2),
    ("bullrush", "Into the bull", 1.8),
    ("spin", "Board spins", 1.8),
    ("route", "Way to finish", 3.0),
    ("pull", "Darts are pulled", 2.4),
    ("robin", "Robin Hood", 2.0),
    ("bounce", "Bounce-out", 1.8),
    ("wallhit", "Into the wall", 1.6),
    ("crack", "Board breaks", 2.0),
    ("flight", "Flying dart", 1.3),
    ("rain", "Raining darts", 2.0),
    ("balloon", "Balloon pops", 1.6),
    ("clash", "Darts collide", 1.6),
    ("closest", "Closest to the bull", 2.4),
    ("thrower", "Player throws", 2.0),
    ("walkon", "Walk-on", 3.0),
    ("crowd", "Crowd goes wild", 2.4),
    ("pint", "Beer is poured", 2.4),
    ("heartbeat", "Heartbeat", 2.4),
    ("tally", "Tally marks", 1.8),
    ("dart", "Dart hits the board", 1.2),
    ("rocket", "Rocket", 1.2),
    ("meteor", "Meteor", 1.2),
    ("curtain", "Curtain", 0.5),
    ("countdown", "3-2-1", 2.1),
];

/// How long an act plays before the words
pub fn secs(act: &str, card: f32) -> f32 {
    ACTS.iter().find(|a| a.0 == act).map_or(0.0, |a| a.2).min(card * 0.62)
}

// --- The board, true to scale: 1.0 is the outer edge of the doubles, up is positive ---------------------

const ORDER: [i64; 20] = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
type Spot = (f32, f32);

/// The middle of a field: "T20", "D16", "S11", "20", "BULL", "25"
fn field(label: &str) -> Spot {
    let l = label.trim().to_uppercase();
    if l.starts_with('M') {
        return (1.35, 0.15);
    }
    if l.contains("BULL") || l == "D25" || l == "50" {
        return (0.0, 0.0);
    }
    let n: i64 = l.trim_start_matches(|c: char| !c.is_ascii_digit()).parse().unwrap_or(0);
    let Some(i) = ORDER.iter().position(|o| *o == n) else {
        return if n == 25 { (0.05, 0.04) } else { (1.35, 0.15) };
    };
    let r = if l.starts_with('T') { 0.605 } else if l.starts_with('D') { 0.975 } else { 0.79 };
    let a = i as f32 / 20.0 * TAU;
    (a.sin() * r, a.cos() * r)
}

/// Which bed a place is in: its sector, and 0 bull, 1 outer bull, 2 single, 3 triple, 4 double, 5 off the board.
/// `px` is the size of one LED: thin rings stay at least that wide.
fn bed(u: f32, v: f32, px: f32) -> (i64, u8) {
    let d = (u * u + v * v).sqrt();
    let sector = ((u.atan2(v) / TAU * 20.0 + 0.5).floor() as i64).rem_euclid(20);
    let half = (px * 0.55).max(0.026);
    let ring = if d < (px * 0.7).max(0.04) {
        0
    } else if d < (px * 1.5).max(0.095) {
        1
    } else if (d - 0.605).abs() < half {
        3
    } else if d > 1.0 + px * 0.3 {
        5
    } else if d > 0.975 - half {
        4
    } else {
        2
    };
    (sector, ring)
}

/// Part of the board: `eye` is the place shown at LED (x, y), `r` the board's radius in LEDs
struct View {
    eye: Spot,
    x: f32,
    y: f32,
    r: f32,
}

impl View {
    fn middle(c: &Canvas, eye: Spot, r: f32) -> View {
        View { eye, x: (c.w as f32 - 1.0) / 2.0, y: (c.h as f32 - 1.0) / 2.0, r }
    }

    fn at(&self, p: Spot) -> Spot {
        (self.x + (p.0 - self.eye.0) * self.r, self.y - (p.1 - self.eye.1) * self.r)
    }

    /// `hot`: the field around this place, in this colour. The wall around the board is of bricks when asked for.
    fn draw(&self, c: &mut Canvas, light: f32, hot: Option<(Spot, Rgb)>, bricks: bool) {
        let px = 1.0 / self.r;
        let target = hot.map(|(p, col)| (bed(p.0, p.1, px), col));
        for y in 0..c.h {
            for x in 0..c.w {
                let (u, v) = ((x as f32 - self.x) * px + self.eye.0, (self.y - y as f32) * px + self.eye.1);
                let (sector, ring) = bed(u, v, px);
                if let Some(((s, r), col)) = target {
                    if r == ring && r < 5 && (r < 2 || s == sector) {
                        c.set(x, y, col);
                        continue;
                    }
                }
                let even = sector % 2 == 0;
                let col = match ring {
                    0 => [230.0, 20.0, 25.0],
                    1 => [0.0, 165.0, 60.0],
                    3 | 4 => if even { [230.0, 20.0, 25.0] } else { [0.0, 165.0, 60.0] },
                    2 => if even { [14.0, 14.0, 20.0] } else { [200.0, 170.0, 120.0] },
                    _ if bricks => {
                        let row = y.div_euclid(3);
                        if y.rem_euclid(3) == 2 || (x + row.rem_euclid(2) * 3).rem_euclid(6) == 5 { [45.0, 40.0, 40.0] } else { [150.0, 50.0, 30.0] }
                    }
                    _ => [0.0; 3],
                };
                c.set(x, y, scale(col, light));
            }
        }
    }
}

/// A dart with its tip at (x, y); (dx, dy) leads from the tip to the flight
fn dart(c: &mut Canvas, x: f32, y: f32, dx: f32, dy: f32, len: f32, col: Rgb) {
    let n = (dx * dx + dy * dy).sqrt().max(0.01);
    let (dx, dy) = (dx / n, dy / n);
    let steps = (len * 2.0) as i32;
    for i in 0..=steps {
        let part = i as f32 / steps.max(1) as f32;
        let (px, py) = (x + dx * len * part, y + dy * len * part);
        let tone = if part < 0.2 { STEEL } else if part < 0.55 { AMBER } else if part < 0.7 { scale(STEEL, 0.6) } else { col };
        let wide = if part >= 0.7 { (len * 0.14).max(1.0) } else if (0.2..0.55).contains(&part) { len * 0.05 } else { 0.0 };
        let mut o = -wide;
        while o <= wide + 0.01 {
            c.set((px - dy * o).round() as i32, (py + dx * o).round() as i32, tone);
            o += 0.5;
        }
    }
}

fn flash(c: &mut Canvas, col: Rgb, k: f32) {
    if k > 0.0 {
        c.px.iter_mut().for_each(|p| *p = mix(*p, col, k));
    }
}

fn ring(c: &mut Canvas, x: f32, y: f32, r: f32, col: Rgb) {
    for yy in 0..c.h {
        for xx in 0..c.w {
            let d = ((xx as f32 - x).powi(2) + (yy as f32 - y).powi(2)).sqrt();
            c.add(xx, yy, scale(col, (1.0 - (d - r).abs() / 1.2).max(0.0)));
        }
    }
}

/// Bits fly away from (x, y); k 0..1
fn burst(c: &mut Canvas, x: f32, y: f32, k: f32, reach: f32, col: Rgb) {
    for i in 0..26 {
        let a = rnd(i * 13 + 5) * TAU;
        let far = reach * k * (0.35 + 0.65 * rnd(i * 7 + 2));
        let c2 = scale(if i % 3 == 0 { WHITE } else { mix(col, AMBER, rnd(i * 3)) }, (1.0 - k).max(0.0));
        c.glow(x + a.cos() * far, y + a.sin() * far + reach * 0.35 * k * k, c2);
    }
}

fn ease(k: f32) -> f32 {
    let k = k.clamp(0.0, 1.0);
    k * k * (3.0 - 2.0 * k)
}

/// 0..1 while k goes from a to b
fn part(k: f32, a: f32, b: f32) -> f32 {
    ((k - a) / (b - a)).clamp(0.0, 1.0)
}

/// A dart on its way from the player to a place on the board; k 1 = it sticks
fn incoming(c: &mut Canvas, to: Spot, k: f32, col: Rgb) {
    let (w, h) = (c.w as f32, c.h as f32);
    let len = (h * 0.62).max(5.0);
    let far = 1.0 - k;
    dart(c, to.0 + far * w * 0.6, to.1 + far * h * 0.7 - (k * PI).sin() * h * 0.15, 1.0, 0.55, len * (1.0 + far * 0.6), col);
}

const WALK: [&str; 2] = ["..n..|..n..|.111.|1.1.1|..1..|.b.b.|b...b", "..n..|..n..|.111.|.111.|..1..|..bb.|..b.b"];
const THROW: [&str; 2] = ["..n.n|..nn.|.11..|1.1..|..1..|.b.b.|.b.b.", "..n..|..n..|.1111|1.1..|..1..|.b.b.|.b.b."];

/// k: 0..1
pub fn play(c: &mut Canvas, act: &str, k: f32, m: &Moment) {
    let col = m.color;
    let (w, h) = (c.w as f32, c.h as f32);
    let (mx, my) = ((w - 1.0) / 2.0, (h - 1.0) / 2.0);
    let size = (c.h / 8).max(1);
    // A flat panel goes closer, so the board fills it
    let close = h.max(w * 0.42);
    // Where the last dart is; without the board's own numbers, the middle of its field
    let spots: Vec<Spot> = m.darts.iter().map(|(label, at)| at.unwrap_or_else(|| field(label))).collect();
    let last = spots.last().copied().unwrap_or_else(|| field("T20"));
    let on_board = |p: Spot| (p.0 * p.0 + p.1 * p.1).sqrt() <= 1.01;
    let pulse = 0.55 + 0.45 * (k * 26.0).sin();
    match act {
        "landed" => {
            let near = ease(part(k, 0.0, 0.5));
            let eye = (last.0 * near, last.1 * near);
            let v = View::middle(c, eye, h * 0.5 + (close * 1.6 - h * 0.5) * near);
            let hit = part(k, 0.25, 0.5);
            let hot = (hit >= 1.0 && on_board(last)).then(|| (last, scale(mix(col, WHITE, 0.25), pulse)));
            v.draw(c, 0.6, hot, !on_board(last));
            if hit > 0.0 {
                let to = v.at(last);
                incoming(c, to, hit, col);
                if hit >= 1.0 {
                    ring(c, to.0, to.1, part(k, 0.5, 0.8) * w * 0.6, scale(WHITE, 1.0 - part(k, 0.5, 0.8)));
                }
            }
        }
        "segment" => {
            let target = if on_board(last) { last } else { field("T20") };
            let v = View::middle(c, (target.0 * 0.92, target.1 * 0.92), close * (0.8 + 0.5 * ease(k)));
            v.draw(c, 0.35, Some((target, scale(mix(col, WHITE, 0.3), pulse))), false);
        }
        "three" => {
            let mut to: Vec<Spot> = spots.iter().copied().filter(|p| on_board(*p)).collect();
            while to.len() < 3 {
                to.push(to.last().copied().unwrap_or_else(|| field("T20")));
            }
            let to = &to[to.len() - 3..];
            let eye = (to.iter().map(|p| p.0).sum::<f32>() / 3.0, to.iter().map(|p| p.1).sum::<f32>() / 3.0);
            let shake = (0..3).map(|i| part(k, 0.24 + 0.27 * i as f32, 0.38 + 0.27 * i as f32)).filter(|s| *s > 0.0 && *s < 1.0).map(|s| (s * 25.0).sin() * (1.0 - s)).sum::<f32>();
            let mut v = View::middle(c, eye, close * 0.95);
            v.x += shake.round();
            v.draw(c, 0.5, None, false);
            for (i, p) in to.iter().enumerate() {
                let fly = part(k, 0.02 + 0.27 * i as f32, 0.24 + 0.27 * i as f32);
                if fly > 0.0 {
                    // Beside each other, also when all three are in one bed
                    let at = v.at(*p);
                    let side = (i as f32 - 1.0) * (w / 9.0).clamp(1.0, 5.0);
                    incoming(c, (at.0 + side, at.1 + (i as f32 - 1.0).abs()), fly, col);
                }
            }
            flash(c, WHITE, shake.abs() * 0.35);
        }
        "bullrush" => {
            let near = part(k, 0.0, 0.7);
            let v = View::middle(c, (0.0, 0.0), h * (0.5 + 5.0 * near * near));
            v.draw(c, 0.7, None, false);
            let fly = part(k, 0.35, 0.7);
            if fly > 0.0 {
                incoming(c, (mx, my), fly, col);
            }
            let bang = part(k, 0.7, 1.0);
            if bang > 0.0 {
                flash(c, col, (1.0 - bang) * 0.7);
                ring(c, mx, my, bang * w * 0.7, WHITE);
            }
        }
        "spin" => {
            let turn = (1.0 - (1.0 - k).powi(3)) * 2.5;
            backgrounds::dartboard(c, mx, my, (h * 0.95).min(w * 0.5), turn, 0.8);
            ring(c, mx, my, (k * 3.0).fract() * w * 0.6, scale(col, 0.6));
        }
        "route" => {
            let way: Vec<Spot> = if m.checkout.is_empty() { vec![field("T20"), field("T20"), field("BULL")] } else { m.checkout.iter().map(|l| field(l)).collect() };
            let n = way.len() as f32;
            let i = ((k * n) as usize).min(way.len() - 1);
            let step = (k * n).fract();
            let from = if i == 0 { way[0] } else { way[i - 1] };
            let go = ease(step / 0.35);
            let eye = (from.0 + (way[i].0 - from.0) * go, from.1 + (way[i].1 - from.1) * go);
            let v = View::middle(c, eye, close * 1.15);
            let lit = if i + 1 == way.len() { [40.0, 255.0, 110.0] } else { col };
            v.draw(c, 0.35, (go >= 1.0).then(|| (way[i], scale(mix(lit, WHITE, 0.2), 0.6 + 0.4 * (step * 25.0).sin()))), false);
            if go >= 1.0 {
                let at = v.at(way[i]);
                ring(c, at.0, at.1, h * (1.0 - step) * 0.9, scale(lit, 0.8));
            }
        }
        "pull" => {
            let v = View::middle(c, (0.0, 0.45), close * 0.85);
            v.draw(c, 0.45, None, false);
            for i in 0..3 {
                let p = spots.get(i).copied().filter(|p| on_board(*p) && p.1 > -0.4).unwrap_or(field(["T20", "5", "1"][i]));
                let at = v.at(p);
                let out = ease(part(k, 0.1 + 0.27 * i as f32, 0.34 + 0.27 * i as f32));
                if out < 1.0 {
                    let x = (at.0 + (i as f32 - 1.0) * w * 0.14).min(w - 4.0).max(1.0);
                    dart(c, x + out * w * 0.7, at.1 + out * h * 0.8, 1.0, 0.55, (h * 0.6).max(5.0), col);
                }
            }
        }
        "robin" | "bounce" | "clash" => {
            let len = (w * 0.34).min(h * 1.6).max(5.0);
            let wall = w - (w / 10.0).max(2.0);
            if act != "clash" {
                // The board from the side
                for x in wall as i32..c.w {
                    for y in 0..c.h {
                        c.set(x, y, scale(if y * 5 / c.h % 2 == 0 { [200.0, 170.0, 120.0] } else { [0.0, 130.0, 50.0] }, 0.6));
                    }
                }
            }
            match act {
                "robin" => {
                    let hit = part(k, 0.0, 0.45);
                    let split = part(k, 0.45, 1.0);
                    if split <= 0.0 {
                        dart(c, wall, my, -1.0, 0.0, len, AMBER);
                    } else {
                        // The first dart splits in two
                        dart(c, wall, my - split * h * 0.7, -1.0, -split, len * 0.9, scale(AMBER, 1.0 - split * 0.6));
                        dart(c, wall, my + split * h * 0.7, -1.0, split, len * 0.9, scale(AMBER, 1.0 - split * 0.6));
                    }
                    let tip = if split > 0.0 { wall - len * (1.0 - ease(split * 3.0)) } else { (wall - len) * hit };
                    dart(c, tip, my, -1.0, 0.0, len, col);
                    if split > 0.0 {
                        burst(c, wall - len, my, split, w * 0.45, col);
                        flash(c, WHITE, (1.0 - split * 5.0).max(0.0) * 0.6);
                    }
                }
                "bounce" => {
                    let hit = part(k, 0.0, 0.38);
                    let back = part(k, 0.38, 1.0);
                    if back <= 0.0 {
                        dart(c, wall * hit, my, -1.0, 0.0, len, col);
                    } else {
                        let a = back * 5.0;
                        let x = wall - back * w * 0.45;
                        let y = my - (back * PI * 0.7).sin() * h * 0.4 + back * back * h * 1.5;
                        dart(c, x, y, -a.cos(), a.sin(), len, col);
                        burst(c, wall, my, back.min(1.0), h * 0.6, WHITE);
                    }
                }
                _ => {
                    let meet = part(k, 0.0, 0.5);
                    let gone = part(k, 0.5, 1.0);
                    if gone <= 0.0 {
                        dart(c, mx * meet, my, -1.0, 0.0, len, col);
                        dart(c, w - mx * meet, my, 1.0, 0.0, len, RED);
                    } else {
                        ring(c, mx, my, gone * w * 0.6, scale(WHITE, 1.0 - gone));
                        burst(c, mx, my, gone, w * 0.6, col);
                        dart(c, mx - gone * w * 0.4, my - gone * h, -1.0, -gone * 2.0, len, col);
                        dart(c, mx + gone * w * 0.4, my - gone * h, 1.0, -gone * 2.0, len, RED);
                        flash(c, WHITE, (1.0 - gone * 4.0).max(0.0) * 0.8);
                    }
                }
            }
        }
        "wallhit" => {
            let v = View { eye: (1.0, 0.0), x: w * 0.38, y: my, r: h * 0.9 };
            let hit = part(k, 0.0, 0.4);
            let after = part(k, 0.4, 1.0);
            v.draw(c, 0.6, None, true);
            let to = (w * 0.62, my);
            if after > 0.0 {
                for i in 0..5 {
                    let a = i as f32 / 5.0 * TAU + 0.5;
                    let far = h * 0.6 * ease(after * 3.0);
                    for s in 0..far as i32 {
                        let bend = rnd(i * 17 + s as i64) * 1.4 - 0.7;
                        c.set((to.0 + a.cos() * s as f32 + bend) as i32, (to.1 + a.sin() * s as f32) as i32, [10.0; 3]);
                    }
                }
                burst(c, to.0, to.1, after, h * 0.9, [190.0, 90.0, 60.0]);
            }
            incoming(c, to, hit, col);
        }
        "crack" => {
            let fall = part(k, 0.4, 1.0);
            let slab = (h * 0.45).max(6.0);
            let mut board = Canvas::new(c.w, c.h);
            backgrounds::dartboard(&mut board, mx, my, (h * 0.75).min(w * 0.5).max(w * 0.3), 0.0, 0.8);
            let shake = if fall <= 0.0 { ((k * 120.0).sin() * k * 3.0).round() } else { 0.0 };
            for y in 0..c.h {
                for x in 0..c.w {
                    let p = board.get(x, y);
                    // Five pieces, each with its own way down
                    let piece = ((x as f32 - mx + (y as f32 - my) * 0.6) / slab + 10.0).floor() as i64;
                    let edge = (((x as f32 - mx + (y as f32 - my) * 0.6) / slab + 10.0).fract() * slab) < 1.0;
                    let p = if edge && k > 0.12 * rnd(piece) + 0.1 { WHITE } else { p };
                    if p.iter().sum::<f32>() < 1.0 || (edge && board.get(x, y) == [0.0; 3]) {
                        continue;
                    }
                    let delay = rnd(piece * 5 + 1) * 0.35;
                    let f = part(fall, delay, 1.0);
                    c.set(x + shake as i32 + ((rnd(piece * 3) - 0.5) * f * w * 0.5) as i32, y + (f * f * h * 1.5) as i32, p);
                }
            }
            flash(c, RED, (part(k, 0.35, 0.4) - part(k, 0.4, 0.6)).max(0.0) * 0.6);
        }
        "flight" => {
            let len = w * 0.62;
            let tip = -2.0 + k * (w + len + 6.0);
            for y in 0..c.h {
                let speed = 1.0 + rnd(y as i64 * 11);
                for x in 0..c.w {
                    let line = (x as f32 * 0.12 + k * 9.0 * speed + rnd(y as i64) * 7.0).fract();
                    if (x as f32) < tip {
                        c.set(x, y, scale(col, (0.55 - line).max(0.0) * 0.7));
                    }
                }
            }
            dart(c, tip, my, -1.0, 0.0, len, col);
        }
        "rain" => {
            let each = 4 * size;
            for i in 0..(c.w / each + 1) {
                let late = rnd(i as i64 * 31 + 3) * 0.55;
                let fall = part(k, late, late + 0.35);
                if fall <= 0.0 {
                    continue;
                }
                let x = ((i * each + each / 2) as f32).min(w - 1.0);
                let tone = if i % 3 == 0 { col } else if i % 3 == 1 { RED } else { AMBER };
                let ground = h - 1.0 - rnd(i as i64 * 7) * h * 0.2;
                dart(c, x, fall * fall * ground, 0.0, -1.0, (h * 0.75).max(5.0), tone);
                if fall >= 1.0 {
                    burst(c, x, ground, part(k, late + 0.35, late + 0.6), h * 0.5, tone);
                }
            }
        }
        "balloon" => {
            let r = h * 0.42;
            let (bx, by) = (w * 0.68, my + (k * 9.0).sin() * 0.6);
            let hit = part(k, 0.0, 0.5);
            let pop = part(k, 0.5, 1.0);
            if pop <= 0.0 {
                for y in 0..c.h {
                    for x in 0..c.w {
                        let (dx, dy) = (x as f32 - bx, y as f32 - by);
                        if dx * dx + dy * dy <= r * r {
                            c.set(x, y, if (dx + r * 0.4).abs() < r * 0.22 && (dy + r * 0.4).abs() < r * 0.22 { WHITE } else { RED });
                        }
                    }
                }
                dart(c, (bx - r) * hit, my, -1.0, 0.0, (w * 0.4).min(h * 1.6), col);
            } else {
                burst(c, bx, by, pop, w * 0.6, RED);
                burst(c, bx, by, (pop * 1.4).min(1.0), w * 0.4, col);
                dart(c, bx - r + pop * w, my, -1.0, 0.0, (w * 0.4).min(h * 1.6), col);
                flash(c, WHITE, (1.0 - pop * 5.0).max(0.0) * 0.7);
            }
        }
        "closest" => {
            let v = View::middle(c, (0.0, 0.0), h * 2.6);
            v.draw(c, 0.5, None, false);
            for (i, (x, y, tone)) in [(mx - w * 0.24, my - h * 0.12, RED), (mx, my, col)].into_iter().enumerate() {
                let fly = part(k, 0.05 + 0.32 * i as f32, 0.28 + 0.32 * i as f32);
                if fly > 0.0 {
                    incoming(c, (x, y), fly, tone);
                }
            }
            let win = part(k, 0.62, 1.0);
            if win > 0.0 {
                ring(c, mx, my, (win * 2.0).fract() * h, col);
            }
        }
        "thrower" => {
            let k7 = c.h / 7;
            let man = 5.0 * k7 as f32;
            let r = my.min(w * 0.22);
            let bx = w - r - 1.0;
            backgrounds::dartboard(c, bx, my, r, 0.0, 0.7);
            let gone = part(k, 0.35, 0.75);
            icons::sprite(THROW[(k > 0.35) as usize], c, 0, c.h - 7 * k7, k7.max(1), col);
            if gone > 0.0 {
                let tip = man + (bx - man) * gone;
                dart(c, tip, my - (gone * PI).sin() * h * 0.2, -1.0, 0.0, (w * 0.2).max(4.0), col);
            }
            let hit = part(k, 0.75, 1.0);
            if hit > 0.0 {
                ring(c, bx, my, hit * w * 0.6, scale(WHITE, 1.0 - hit));
                flash(c, WHITE, (1.0 - hit * 3.0).max(0.0) * 0.4);
            }
        }
        "walkon" => {
            // Two spotlights look for the player, who walks to the middle
            for (i, tone) in [col, AMBER].into_iter().enumerate() {
                let foot = mx + (k * 7.0 + i as f32 * 2.6).sin() * w * 0.45 * (1.0 - ease(part(k, 0.5, 0.9)));
                let top = if i == 0 { w * 0.1 } else { w * 0.9 };
                for y in 0..c.h {
                    let d = y as f32 / h;
                    let x = top + (foot - top) * d;
                    let wide = 0.8 + d * h * 0.28;
                    for xx in 0..c.w {
                        c.add(xx, y, scale(tone, (1.0 - (xx as f32 - x).abs() / wide).max(0.0) * 0.4));
                    }
                }
            }
            for i in 0..4 {
                if rnd((k * 24.0) as i64 * 5 + i) > 0.75 {
                    c.set((rnd((k * 24.0) as i64 + i * 77) * w) as i32, (rnd(i * 5 + (k * 24.0) as i64) * h * 0.5) as i32, WHITE);
                }
            }
            let k7 = (c.h / 7).max(1);
            let walk = part(k, 0.05, 0.75);
            let x = -6.0 * k7 as f32 + (mx + 4.0 * k7 as f32) * walk;
            let pose = if walk < 1.0 { WALK[(k * 16.0) as usize % 2] } else { THROW[0] };
            icons::sprite(pose, c, x as i32, c.h - 7 * k7, k7, col);
        }
        "crowd" => {
            for x in 0..c.w {
                for y in 0..c.h {
                    let beam = ((x as f32 / w * 5.0 + k * 6.0).sin() * 0.5 + 0.5) * (1.0 - y as f32 / h);
                    c.set(x, y, scale(col, beam * 0.45));
                }
            }
            for i in 0..3 {
                let n = (k * 20.0) as i64;
                c.glow(rnd(n * 3 + i * 31) * w, rnd(n * 7 + i) * h * 0.5, scale(WHITE, (rnd(n + i * 9) > 0.5) as i32 as f32));
            }
            let each = 4 * size;
            for i in 0..(c.w / each + 1) {
                let jump = ((k * 22.0 + rnd(i as i64 * 3) * TAU).sin().max(0.0) * h * 0.25).round() as i32;
                let shirt = [col, RED, AMBER, [40.0, 120.0, 255.0]][(rnd(i as i64 * 19) * 4.0) as usize % 4];
                let (x, y) = (i * each, c.h - 3 * size - jump);
                let up = jump > 0;
                c.fill(Rect { x: x + size, y, w: size, h: size }, [220.0, 150.0, 100.0]);
                c.fill(Rect { x: x + size, y: y + size, w: size, h: 4 * size }, shirt);
                for side in [0, 2] {
                    c.fill(Rect { x: x + side * size, y: if up { y - size } else { y + size }, w: size, h: size }, if up { [220.0, 150.0, 100.0] } else { shirt });
                }
            }
        }
        "pint" => {
            let level = h * (1.05 - 1.0 * ease(part(k, 0.0, 0.8)));
            for x in 0..c.w {
                let top = level + (x as f32 * 0.5 + k * 14.0).sin() * 0.7 * (1.0 - k);
                for y in 0..c.h {
                    let d = y as f32 - top;
                    if d >= 0.0 {
                        let bubble = rnd(x as i64 * 71 + (y as i64 + (k * 30.0) as i64) * 13) > 0.94;
                        c.set(x, y, if d < h * 0.24 { [240.0, 235.0, 215.0] } else if bubble { [255.0, 235.0, 150.0] } else { scale(AMBER, 0.75) });
                    }
                }
            }
            if k < 0.7 {
                c.fill(Rect { x: c.w / 2 - size / 2, y: 0, w: size, h: level as i32 + 1 }, AMBER);
            }
        }
        "heartbeat" => {
            // Two beats run through; the line fades behind the pen
            let head = k * 2.0 * w;
            let mut before = my;
            for i in 0..(w * 2.0) as i32 {
                let age = head - i as f32;
                if age < 0.0 {
                    break;
                }
                let at = (i as f32 / w).fract();
                let y = my - h * 0.46 * match at {
                    a if (0.40..0.45).contains(&a) => -(a - 0.40) / 0.05 * 0.4,
                    a if (0.45..0.52).contains(&a) => -0.4 + (a - 0.45) / 0.07 * 1.4,
                    a if (0.52..0.60).contains(&a) => 1.0 - (a - 0.52) / 0.08 * 1.7,
                    a if (0.60..0.66).contains(&a) => -0.7 + (a - 0.60) / 0.06 * 0.7,
                    _ => 0.0,
                };
                let tone = scale(if age < 1.5 { WHITE } else { col }, 1.0 - age / w);
                // One line without gaps, also where it is steep
                if age <= w {
                    let (a, b) = (before.min(y).round() as i32, before.max(y).round() as i32);
                    c.fill(Rect { x: i % c.w, y: a, w: 1, h: b - a + size }, tone);
                }
                before = y;
            }
        }
        "tally" => {
            c.px.fill([4.0, 20.0, 12.0]);
            let gap = (w / 7.0).min(h * 0.55).max(3.0);
            let x0 = mx - gap * 1.5;
            for i in 0..4 {
                let down = part(k, 0.16 * i as f32, 0.16 * i as f32 + 0.13) * (h - 2.0);
                for y in 0..down.ceil() as i32 {
                    c.fill(Rect { x: (x0 + gap * i as f32 + (rnd(y as i64 / 3 + i as i64) - 0.5) * (size - 1).min(1) as f32).round() as i32, y: 1 + y, w: size, h: 1 }, scale(WHITE, 0.7 + 0.3 * rnd(y as i64 * 5 + i as i64)));
                }
            }
            let strike = part(k, 0.68, 0.85);
            let long = gap * 4.4;
            for i in 0..(long * strike * 2.0) as i32 {
                let p = i as f32 / (long * 2.0);
                c.fill(Rect { x: (x0 - gap * 0.7 + p * long) as i32, y: (h * 0.8 - p * h * 0.6) as i32, w: 1, h: size }, mix(col, WHITE, 0.2));
            }
        }
        "countdown" => {
            let n = 3 - (k * 3.0) as i32;
            let part = (k * 3.0).fract();
            let r = c.full();
            backgrounds::draw("tunnel", c, k * 2.0, scale(col, 0.4));
            c.label(r, &n.max(1).to_string(), mix(WHITE, col, part), 0.0);
        }
        "dart" => {
            let radius = h.min(w) / 2.0;
            let cx = w - radius - 0.5;
            let hit = 0.55;
            let shake = if k > hit { ((k * 90.0).sin() * (1.0 - k) * 3.0).round() } else { 0.0 };
            backgrounds::dartboard(c, cx + shake, (h - 1.0) / 2.0, radius, 0.0, 0.7);
            let travel = (k / hit).min(1.0);
            let tip = -2.0 + (cx + 2.0) * travel + shake;
            let y = (h - 1.0) / 2.0 - (travel * std::f32::consts::PI).sin() * h * 0.18;
            let len = (h * 0.55).max(5.0) as i32;
            for i in 0..len {
                let part = i as f32 / len as f32;
                let tone = if part < 0.25 { [200.0; 3] } else if part < 0.6 { [240.0, 190.0, 60.0] } else { col };
                let x = (tip - i as f32).round() as i32;
                c.set(x, y.round() as i32, tone);
                if part > 0.72 {
                    c.set(x, y.round() as i32 - 1, tone);
                    c.set(x, y.round() as i32 + 1, tone);
                }
            }
            if k > hit {
                let flash = 1.0 - (k - hit) / (1.0 - hit);
                for p in c.px.iter_mut() {
                    *p = mix(*p, WHITE, flash * flash * 0.5);
                }
            }
        }
        "rocket" => {
            backgrounds::draw("stars", c, k * 1.5, WHITE);
            let s = (c.h / 12).max(1);
            let x = (w - 8.0 * s as f32) / 2.0;
            let y = h - k * k * (h + 10.0 * s as f32);
            for i in 0..(10 * s) {
                let spread = (i as f32 * 0.35).min(3.0 * s as f32);
                let fade = 1.0 - i as f32 / (10 * s) as f32;
                for j in -(spread as i32)..=(spread as i32) {
                    let c2 = scale(mix(RED, AMBER, fade), fade * (0.5 + 0.5 * backgrounds::rnd((k * 60.0) as i64 * 31 + i as i64 * 7 + j as i64)));
                    c.add((x + 4.0 * s as f32) as i32 + j, (y + 8.0 * s as f32) as i32 + i, c2);
                }
            }
            icons::draw("rocket", c, x as i32, y as i32, s, k * 4.0, col);
        }
        "meteor" => {
            backgrounds::draw("stars", c, k, WHITE);
            let hit = 0.7;
            if k < hit {
                let p = k / hit;
                let (x, y) = (w * (1.05 - p * 0.6), -2.0 + p * (h + 1.0));
                for i in 0..(w as i32 / 2 + 6) {
                    let f = i as f32;
                    let fade = (1.0 - f / (w / 2.0 + 6.0)).powi(2);
                    let c2 = scale(if i < 2 { WHITE } else { mix(col, AMBER, fade) }, fade);
                    for thick in 0..(1 + c.h / 12) {
                        c.glow(x + f * 0.8, y - f * 0.75 + thick as f32, c2);
                    }
                }
            } else {
                let p = (k - hit) / (1.0 - hit);
                let (x, y) = (w * 0.45, h - 1.0);
                for yy in 0..c.h {
                    for xx in 0..c.w {
                        let d = ((xx as f32 - x).powi(2) + (yy as f32 - y).powi(2)).sqrt();
                        let v = (1.0 - (d - p * w * 0.7).abs() / 3.0).max(0.0) + (1.0 - p) * (1.0 - d / (w * 0.6)).max(0.0);
                        c.add(xx, yy, scale(mix(col, WHITE, 1.0 - p), v.min(1.0)));
                    }
                }
            }
        }
        _ => {}
    }
}
