//! Draws what a matrix shows at a point in time. Everything comes from the Picture and the clock, so the LED
//! thread and the previews on the Matrix page draw exactly the same.

use super::acts;
use super::backgrounds;
use super::canvas::*;
use super::font::Font;
use super::icons;
use super::show::{Card, Page, Show};
use crate::py::*;
use serde_json::Value;
use std::sync::Arc;

const GREEN: Rgb = [30.0, 220.0, 90.0];
const RED: Rgb = [255.0, 40.0, 40.0];
const AMBER: Rgb = [255.0, 170.0, 0.0];
/// Pages slide, and moments open and close, over this time
const SLIDE: f32 = 0.35;
/// The score counts down to the new one
const ROLL: f32 = 0.6;

#[derive(Clone, Debug, PartialEq)]
pub struct LivePlayer {
    pub name: String,
    pub score: Option<i64>,
    pub legs: i64,
    pub sets: i64,
    pub average: Option<f64>,
    pub color: Rgb,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Live {
    pub players: Vec<LivePlayer>,
    pub active: usize,
    pub darts: Vec<String>,
    /// Where they are on the board (-1..1, up is positive)
    pub spots: Vec<(f32, f32)>,
    pub points: i64,
    pub checkout: Vec<String>,
    pub leg: i64,
    pub base: i64,
    pub sets: bool,
}

impl Live {
    /// From studio::build_scoreboard
    pub fn from_scoreboard(b: &Obj, colors: &dyn Fn(usize, &[String]) -> Rgb) -> Live {
        let names: Vec<String> = arr(b.get("players")).iter().map(|p| p["name"].as_str().unwrap_or("").to_string()).collect();
        let players: Vec<LivePlayer> = arr(b.get("players"))
            .iter()
            .enumerate()
            .map(|(i, p)| LivePlayer {
                name: names[i].clone(),
                score: p.get("remaining").and_then(Value::as_f64).map(|v| v as i64),
                legs: safe_int(p.get("legs"), 0),
                sets: safe_int(p.get("sets"), 0),
                average: p.get("average").and_then(Value::as_f64),
                color: colors(i, &names),
            })
            .collect();
        let turn = obj_or_empty(b.get("turn"));
        let active = (safe_int(b.get("active"), 0).max(0) as usize).min(players.len().saturating_sub(1));
        // The last turn belongs to the player before until the next one throws
        let mine = safe_int(turn.get("player"), active as i64) == active as i64;
        let throws = if mine { arr(turn.get("throws")) } else { &[] };
        Live {
            darts: throws.iter().filter_map(|t| t.get("label").and_then(Value::as_str)).map(str::to_string).collect(),
            spots: throws.iter().filter_map(|t| Some((t.get("x")?.as_f64()? as f32, t.get("y")?.as_f64()? as f32))).collect(),
            points: if mine { safe_int(turn.get("points"), 0) } else { 0 },
            checkout: arr(b.get("checkout")).iter().map(py_str).collect(),
            leg: safe_int(b.get("leg"), 1),
            base: safe_int(b.get("base_score"), 0),
            sets: b.get("uses_sets") == Some(&Value::Bool(true)),
            active,
            players,
        }
    }

    /// The darts of this visit with their places on the board, as far as they are known
    pub fn darts_at(&self) -> Vec<(String, Option<(f32, f32)>)> {
        let known = self.spots.len() == self.darts.len();
        self.darts.iter().enumerate().map(|(i, d)| (d.clone(), self.spots.get(i).copied().filter(|_| known))).collect()
    }

    pub fn me(&self) -> Option<&LivePlayer> {
        self.players.get(self.active)
    }

    /// {name}, {score}, ... in a text; `more` holds what only the moment knows ({dart}, {total}, ...)
    pub fn fill(&self, text: &str, more: &[(&str, String)]) -> String {
        if !text.contains('{') {
            return text.to_string();
        }
        let mut out = text.to_string();
        for (k, v) in more {
            out = out.replace(&format!("{{{}}}", k), v);
        }
        let me = self.me();
        let other = self.players.iter().enumerate().find(|(i, _)| *i != self.active).map(|(_, p)| p);
        let score = |p: Option<&LivePlayer>| p.and_then(|p| p.score).map(|s| s.to_string()).unwrap_or_default();
        for (k, v) in [
            ("{name}", me.map(|p| p.name.clone()).unwrap_or_default()),
            ("{score}", score(me)),
            ("{total}", self.points.to_string()),
            ("{dart}", self.darts.last().cloned().unwrap_or_default()),
            ("{average}", me.and_then(|p| p.average).map(|a| format!("{:.1}", a)).unwrap_or_default()),
            ("{legs}", self.legs()),
            ("{leg}", self.leg.to_string()),
            ("{checkout}", self.checkout.join(" ")),
            ("{opponent}", other.map(|p| p.name.clone()).unwrap_or_default()),
            ("{opponent_score}", score(other)),
            ("{time}", chrono::Local::now().format("%H:%M").to_string()),
        ] {
            out = out.replace(k, &v);
        }
        out
    }

    fn legs(&self) -> String {
        self.players.iter().map(|p| if self.sets { p.sets } else { p.legs }.to_string()).collect::<Vec<_>>().join("-")
    }

    /// Example numbers for the Matrix page's pictures
    pub fn example(colors: &dyn Fn(usize) -> Rgb) -> Live {
        let p = |i: usize, name: &str, score: i64, legs: i64, avg: f64| LivePlayer { name: name.into(), score: Some(score), legs, sets: 0, average: Some(avg), color: colors(i) };
        Live {
            players: vec![p(0, "Anna", 121, 2, 72.4), p(1, "Max", 264, 1, 65.8)],
            active: 0,
            darts: vec!["T20".into(), "T19".into()],
            spots: vec![(0.02, 0.61), (-0.18, -0.57)],
            points: 117,
            checkout: vec!["T20".into(), "S11".into(), "D25".into()],
            leg: 4,
            base: 501,
            sets: false,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Idle,
    Lobby,
    BullOff,
    Turn,
    /// The match is over, its page still open
    Over,
}

/// A moment of the game with its words filled in
#[derive(Clone, Debug)]
pub struct Moment {
    pub card: Card,
    pub text: String,
    pub color: Rgb,
    pub start: f64,
    pub priority: u8,
    /// The darts of the visit and where they are, and the way to finish, for the acts
    pub darts: Vec<(String, Option<(f32, f32)>)>,
    pub checkout: Vec<String>,
}

impl Moment {
    pub fn end(&self) -> f64 {
        self.start + self.card.secs
    }
}

#[derive(Clone, Debug)]
pub struct Picture {
    pub show: Arc<Show>,
    pub live: Arc<Live>,
    pub mode: Mode,
    pub mode_since: f64,
    /// The active player's score before the last change, and when it changed
    pub roll: (i64, f64),
    pub moments: Vec<Moment>,
    /// Setting up the wiring: 1 = an arrow and a letter, 2 = one LED after the other
    pub wiring: u8,
}

impl Picture {
    pub fn new(show: Arc<Show>, now: f64) -> Picture {
        Picture { show, live: Arc::new(Live::default()), mode: Mode::Idle, mode_since: now, roll: (0, 0.0), moments: Vec::new(), wiring: 0 }
    }

    pub fn playing(&self, now: f64) -> bool {
        self.moments.iter().any(|m| now < m.end())
    }

    /// Add a moment: small ones give way at once, big ones play out and at most two wait behind them
    pub fn push(&mut self, mut m: Moment, now: f64) {
        self.moments.retain(|x| now < x.end());
        let busy = self.moments.iter().filter(|x| x.priority >= 2).map(Moment::end).fold(now, f64::max);
        let highest = self.moments.iter().map(|x| x.priority).max().unwrap_or(0);
        if m.priority < 2 && busy > now {
            return;
        }
        if m.priority < 2 || m.priority >= 4 || highest < 2 {
            self.moments.clear();
            m.start = now;
        } else if self.moments.len() > 2 {
            return;
        } else {
            m.start = busy;
        }
        self.moments.push(m);
    }

    /// "Game on" came too early: Autodarts tells a bull-off, or that the match is gone, only a message later
    pub fn drop_opening(&mut self) {
        let show = Arc::clone(&self.show);
        self.moments.retain(|m| Some(&m.card) != show.moments.get("game_start"));
    }

    pub fn set_live(&mut self, live: Arc<Live>, now: f64) {
        let score = |l: &Live| l.me().and_then(|p| p.score);
        if self.live.active == live.active && self.live.players.len() == live.players.len() {
            if let (Some(a), Some(b)) = (score(&self.live), score(&live)) {
                if a != b {
                    self.roll = (a, now);
                }
            }
        }
        self.live = live;
    }

    pub fn set_mode(&mut self, mode: Mode, now: f64) {
        if self.mode != mode {
            self.mode = mode;
            self.mode_since = now;
        }
    }

    /// r, g, b line by line from the top left, already at the show's brightness
    pub fn draw(&self, w: i64, h: i64, now: f64) -> Vec<u8> {
        let mut c = Canvas::new(w as i32, h as i32);
        if self.wiring > 0 {
            wiring_picture(&mut c, self.wiring, (now - self.mode_since) as f32);
        } else {
            self.compose(&mut c, now);
        }
        let k = self.show.brightness.clamp(1, 100) as f32 / 100.0;
        c.px.iter().flat_map(|p| p.map(|v| (v * k).round().clamp(0.0, 255.0) as u8)).collect()
    }

    fn compose(&self, c: &mut Canvas, now: f64) {
        let Some(m) = self.moments.iter().find(|m| m.start <= now && now < m.end()) else {
            self.pages(c, now);
            return;
        };
        let t = (now - m.start) as f32;
        let left = (m.end() - now) as f32;
        draw_card(c, m, t);
        // It opens from the middle and closes the same way, unless the next one follows on
        let chained = self.moments.iter().any(|x| (x.start - m.end()).abs() < 0.01);
        let edge = 0.18f32.min(m.card.secs as f32 / 6.0);
        let open = (t / edge).min(if chained { 1.0 } else { left / edge }).clamp(0.0, 1.0);
        if open < 1.0 {
            let mut under = Canvas::new(c.w, c.h);
            self.pages(&mut under, now);
            let half = open * c.w as f32 / 2.0;
            let mid = (c.w as f32 - 1.0) / 2.0;
            for y in 0..c.h {
                for x in 0..c.w {
                    if (x as f32 - mid).abs() > half {
                        c.set(x, y, under.get(x, y));
                    }
                }
            }
        }
    }

    fn pages(&self, c: &mut Canvas, now: f64) {
        let since = (now - self.mode_since).max(0.0);
        let own;
        let pages: &[Page] = match self.mode {
            Mode::Turn => &self.show.turn,
            Mode::Idle => {
                if !self.show.idle_on {
                    return;
                }
                &self.show.idle
            }
            Mode::Lobby | Mode::BullOff => {
                let names = self.live.players.iter().map(|p| p.name.as_str()).collect::<Vec<_>>().join(" VS ");
                own = [Page { kind: "text".into(), text: names, color: "#ffffff".into(), ..Page::default() }];
                &own
            }
            Mode::Over => {
                own = [Page { kind: "legs".into(), ..Page::default() }];
                &own
            }
        };
        let total: f64 = pages.iter().map(|p| p.secs).sum();
        if total <= 0.0 {
            return;
        }
        let mut at = since % total;
        for (i, p) in pages.iter().enumerate() {
            if at >= p.secs {
                at -= p.secs;
                continue;
            }
            let t = at as f32;
            self.page(c, p, t, now);
            // Slides up over the page before it
            let first_round = since < p.secs && i == 0;
            if pages.len() > 1 && t < SLIDE && !first_round {
                let before = &pages[(i + pages.len() - 1) % pages.len()];
                let mut old = Canvas::new(c.w, c.h);
                self.page(&mut old, before, before.secs as f32 + t, now);
                let new = c.clone();
                let k = 1.0 - (1.0 - t / SLIDE).powi(3);
                let dy = ((1.0 - k) * c.h as f32).round() as i32;
                c.px.fill([0.0; 3]);
                c.paste(&old, 0, dy - c.h);
                c.paste(&new, 0, dy);
            }
            return;
        }
    }

    fn color(&self, name: &str) -> Rgb {
        hex(name).unwrap_or_else(|| self.live.me().map_or(WHITE, |p| p.color))
    }

    /// The active player's score, counting down to a new one
    fn score(&self, now: f64) -> String {
        let Some(score) = self.live.me().and_then(|p| p.score) else { return String::new() };
        if self.roll.1 <= 0.0 {
            return score.to_string();
        }
        let k = ((now - self.roll.1) as f32 / ROLL).clamp(0.0, 1.0);
        let from = self.roll.0;
        (from + ((score - from) as f32 * (1.0 - (1.0 - k).powi(3))).round() as i64).to_string()
    }

    fn page(&self, c: &mut Canvas, p: &Page, t: f32, now: f64) {
        let col = self.color(&p.color);
        let live = &*self.live;
        let r = c.full();
        backgrounds::draw(&p.bg, c, t, col);
        if p.kind != "art" && p.bg != "none" {
            c.dim(0.35);
        }
        let big = r.h >= 13;
        match p.kind.as_str() {
            "auto" => self.everything(c, col, t, now),
            "score" => {
                let bar = r.h >= 8 && live.base > 0;
                if big && r.w >= 16 {
                    c.label(Rect { h: 5, ..r }, &live.me().map(|p| p.name.clone()).unwrap_or_default(), scale(WHITE, 0.55), t);
                    c.label(Rect { y: 6, h: r.h - 6 - bar as i32, ..r }, &self.score(now), col, t);
                } else {
                    c.label(Rect { h: r.h - bar as i32, ..r }, &self.score(now), col, t);
                }
                if bar {
                    self.bar(c, Rect { y: r.h - 1, h: 1, ..r }, live.active);
                }
            }
            "versus" => self.versus(c, r, t, now),
            "race" => {
                let n = live.players.len().clamp(1, (r.h / 2).max(1) as usize) as i32;
                let each = r.h / n;
                for i in 0..n {
                    let gap = (each > 2) as i32;
                    self.bar(c, Rect { x: 0, y: i * each, w: r.w, h: each - gap }, i as usize);
                }
            }
            "visit" => {
                if live.darts.is_empty() {
                    self.pips(c, Rect { y: r.h / 2 - 1, h: 2, ..r }, 0, col);
                } else {
                    let low = r.h - 2;
                    let alt = live.darts.len() >= 2 && (t / 1.6) as i64 % 2 == 1;
                    let text = if alt { live.points.to_string() } else { live.darts.last().cloned().unwrap_or_default() };
                    c.label(Rect { h: low.max(5), ..r }, &text, if alt { WHITE } else { col }, t);
                    self.pips(c, Rect { y: r.h - 1, h: 1, ..r }, live.darts.len(), col);
                }
            }
            "checkout" => {
                if live.checkout.is_empty() {
                    c.label(r, &self.score(now), col, t);
                } else {
                    self.route(c, r, t);
                }
            }
            "average" => {
                let text = live.me().and_then(|p| p.average).map(|a| format!("{:.1}", a)).unwrap_or_else(|| "-".into());
                self.titled(c, r, "AVG", &text, col, t);
            }
            "name" => c.label(r, &live.me().map(|p| p.name.clone()).unwrap_or_default(), col, t),
            "legs" => {
                if big && r.w >= 16 {
                    c.label(Rect { h: 5, ..r }, if live.sets { "SETS" } else { "LEGS" }, scale(WHITE, 0.55), t);
                }
                let r = if big && r.w >= 16 { Rect { y: 6, h: r.h - 6, ..r } } else { r };
                let text = live.legs();
                if let Some(f) = fit(&text, r.w, r.h) {
                    // Each number in its player's colour
                    let owner: Vec<Option<usize>> = text.chars().scan(0, |n, ch| if ch == '-' { *n += 1; Some(None) } else { Some(Some(*n)) }).collect();
                    let paint = |i: usize, _: i32| Some((owner[i].and_then(|o| live.players.get(o)).map_or([110.0; 3], |p| p.color), 0));
                    c.text(r, r.x + (r.w - f.width(&text)) / 2, r.y + (r.h - f.height()) / 2, &text, f, &paint);
                } else {
                    c.label(r, &text, col, t);
                }
            }
            "board" => {
                let d = r.h.min(r.w);
                let wide = r.w >= d + 11;
                let radius = d as f32 / 2.0;
                let cx = if wide { radius - 0.5 } else { (r.w as f32 - 1.0) / 2.0 };
                let cy = (r.h as f32 - 1.0) / 2.0;
                backgrounds::dartboard(c, cx, cy, radius, 0.0, 0.4);
                for (i, (x, y)) in live.spots.iter().enumerate() {
                    let last = i + 1 == live.spots.len();
                    let c2 = if last && (t * 4.0) as i64 % 2 == 0 { col } else { WHITE };
                    c.set((cx + x * radius * 0.95).round() as i32, (cy - y * radius * 0.95).round() as i32, c2);
                }
                if wide {
                    c.label(Rect { x: d + 1, w: r.w - d - 1, ..r }, &self.score(now), col, t);
                }
            }
            "clock" => {
                let time = chrono::Local::now();
                let dot = if now.fract() < 0.5 { ":" } else { " " };
                let (hh, mm) = (time.format("%H").to_string(), time.format("%M").to_string());
                if r.w < 2 * r.h && r.h >= 14 {
                    let half = r.h / 2;
                    c.label(Rect { h: half - 1, ..r }, &hh, col, t);
                    c.label(Rect { y: half + 1, h: r.h - half - 1, ..r }, &mm, mix(col, WHITE, 0.7), t);
                } else if r.w < 16 {
                    c.label(r, if (now as i64 / 2) % 2 == 0 { &hh } else { &mm }, if (now as i64 / 2) % 2 == 0 { col } else { WHITE }, t);
                } else {
                    // Fitted with its colon, so the numbers stay put while it blinks
                    let full = format!("{}:{}", hh, mm);
                    match fit(&full, r.w, r.h) {
                        Some(f) => c.text(r, (r.w - f.width(&full)) / 2, (r.h - f.height()) / 2, &full, f, &|i, _| (i != 2 || dot == ":").then_some((col, 0))),
                        None => c.label(r, &full, col, t),
                    }
                }
            }
            "text" => c.label(r, &live.fill(&p.text, &[]), col, t),
            _ => {}
        }
    }

    /// Score and what matters right now, laid out for the size of the matrix
    fn everything(&self, c: &mut Canvas, col: Rgb, t: f32, now: f64) {
        let live = &*self.live;
        let (w, h) = (c.w, c.h);
        let score = self.score(now);
        let bar = live.base > 0 && h >= 8;
        let low = h - bar as i32;
        if bar {
            self.bar(c, Rect { x: 0, y: h - 1, w, h: 1 }, live.active);
        }
        if w >= 2 * h || w >= 40 {
            // Score left; the way to finish or this visit right
            let left = if w >= 48 { w * 2 / 5 } else { w / 2 - 1 };
            let right = Rect { x: left + 2, y: 0, w: w - left - 2, h: low };
            if h >= 15 {
                c.label(Rect { x: 0, y: 0, w: left, h: 5 }, &live.me().map(|p| p.name.clone()).unwrap_or_default(), scale(WHITE, 0.6), t);
                c.label(Rect { x: 0, y: 6, w: left, h: low - 7 }, &score, col, t);
                let legs = Rect { h: 5, ..right };
                if live.players.len() > 1 && live.players.len() < 4 {
                    c.label(legs, &live.legs(), scale(WHITE, 0.6), t);
                }
                self.now_line(c, Rect { y: 6, h: low - 7, ..right }, col, t);
            } else {
                c.label(Rect { x: 0, y: 0, w: left, h: low }, &score, col, t);
                self.now_line(c, right, col, t);
            }
        } else if h >= 13 {
            c.label(Rect { x: 0, y: 0, w, h: low - 6 }, &score, col, t);
            self.now_line(c, Rect { x: 0, y: low - 5, w, h: 5 }, col, t);
        } else {
            c.label(Rect { x: 0, y: 0, w, h: low }, &score, col, t);
        }
    }

    /// The checkout, else the darts of this visit, else the average
    fn now_line(&self, c: &mut Canvas, r: Rect, col: Rgb, t: f32) {
        let live = &*self.live;
        if !live.checkout.is_empty() {
            self.route(c, r, t);
        } else if !live.darts.is_empty() {
            let show_total = live.darts.len() > 1 && (t / 1.6) as i64 % 2 == 1;
            let text = if show_total { live.points.to_string() } else { live.darts.last().cloned().unwrap_or_default() };
            c.label(r, &text, if show_total { AMBER } else { mix(col, WHITE, 0.7) }, t);
        } else if let Some(a) = live.me().and_then(|p| p.average).filter(|a| *a > 0.0) {
            c.label(r, &format!("{:.0}", a), scale(WHITE, 0.4), t);
        } else {
            self.pips(c, Rect { y: r.y + r.h / 2, h: 1, ..r }, 0, col);
        }
    }

    /// The darts to finish: all beside each other, or one after the other
    fn route(&self, c: &mut Canvas, r: Rect, t: f32) {
        let route = &self.live.checkout;
        let all = clean(&route.join(" "));
        if let Some(f) = fit(&all, r.w, r.h) {
            let last = all.rfind(' ').map_or(0, |i| i + 1);
            let x = r.x + (r.w - f.width(&all)) / 2;
            c.text(r, x, r.y + (r.h - f.height()) / 2, &all, f, &|i, _| Some((if i >= last { GREEN } else { WHITE }, 0)));
            return;
        }
        let i = (t / 1.1) as usize % route.len();
        let last = i + 1 == route.len();
        c.label(r, &route[i], if last { GREEN } else { WHITE }, t);
    }

    fn versus(&self, c: &mut Canvas, r: Rect, t: f32, now: f64) {
        let live = &*self.live;
        let n = live.players.len();
        if n < 2 {
            c.label(r, &self.score(now), self.color("player"), t);
            return;
        }
        let beside = r.w >= 2 * r.h;
        let room = if beside { r.w / 12 } else { r.h / 6 }.max(1) as usize;
        // Not everyone fits: whoever throws comes first
        let shown: Vec<usize> = if n <= room { (0..n).collect() } else { (0..room).map(|k| (live.active + k) % n).collect() };
        for (k, i) in shown.iter().enumerate() {
            let (k, m) = (k as i32, shown.len() as i32);
            let cell = if beside { Rect { x: k * r.w / m, y: 0, w: r.w / m - 1, h: r.h } } else { Rect { x: 0, y: k * r.h / m, w: r.w, h: r.h / m - (r.h >= 11) as i32 } };
            let on = *i == live.active;
            let text = if on { self.score(now) } else { live.players[*i].score.map(|s| s.to_string()).unwrap_or_default() };
            c.label(Rect { h: cell.h - (beside && cell.h >= 8) as i32, ..cell }, &text, scale(live.players[*i].color, if on { 1.0 } else { 0.35 }), t);
            if on && beside && cell.h >= 8 {
                c.fill(Rect { y: cell.y + cell.h - 1, h: 1, ..cell }, live.players[*i].color);
            }
        }
    }

    /// How far a player has come from the starting score to zero
    fn bar(&self, c: &mut Canvas, r: Rect, player: usize) {
        let Some(p) = self.live.players.get(player) else { return };
        let done = p.score.map_or(0.0, |s| 1.0 - s as f32 / self.live.base.max(1) as f32).clamp(0.0, 1.0);
        let lit = done * r.w as f32;
        for x in 0..r.w {
            let k = (lit - x as f32).clamp(0.0, 1.0);
            c.fill(Rect { x: r.x + x, w: 1, ..r }, mix(scale(p.color, 0.08), scale(p.color, 0.8), k));
        }
    }

    /// Three marks, one per dart thrown
    fn pips(&self, c: &mut Canvas, r: Rect, thrown: usize, col: Rgb) {
        let w = ((r.w - 2) / 3).clamp(1, 6);
        let x = r.x + (r.w - 3 * w - 2) / 2;
        for i in 0..3 {
            c.fill(Rect { x: x + i * (w + 1), w, ..r }, if (i as usize) < thrown { col } else { [28.0; 3] });
        }
    }

    fn titled(&self, c: &mut Canvas, r: Rect, title: &str, text: &str, col: Rgb, t: f32) {
        let quiet = scale(WHITE, 0.5);
        if r.h >= 13 {
            c.label(Rect { h: 5, ..r }, title, quiet, t);
            c.label(Rect { y: 6, h: r.h - 6, ..r }, text, col, t);
        } else if r.w >= 30 {
            c.label(Rect { w: 11, ..r }, title, quiet, t);
            c.label(Rect { x: 13, w: r.w - 13, ..r }, text, col, t);
        } else if t < 1.0 {
            c.label(r, title, quiet, t);
        } else {
            c.label(r, text, col, t - 1.0);
        }
    }
}

fn draw_card(c: &mut Canvas, m: &Moment, t: f32) {
    let card = &m.card;
    let act = acts::secs(&card.act, card.secs as f32);
    if t < act && card.act != "curtain" {
        acts::play(c, &card.act, t / act, m);
        return;
    }
    let t2 = if card.act == "curtain" { t } else { t - act };
    backgrounds::draw(&card.bg, c, t2, m.color);
    let text = clean(&m.text);
    let has_icon = card.icon != "none";
    if text.is_empty() && !has_icon {
        return;
    }
    if card.bg != "none" {
        c.dim(0.6);
    }
    let r = c.full();
    // White words on a picture in the same colour
    let own_color = ["solid", "flash", "shockwave", "lava", "spiral", "tunnel", "scan", "lightning"].contains(&card.bg.as_str());
    let col = if own_color { mix(m.color, WHITE, 0.8) } else { m.color };
    let time_left = card.secs as f32 - act;
    if !has_icon {
        words(c, r, &text, &card.motion, col, t2, time_left);
    } else if text.is_empty() {
        let k = (r.w.min(r.h) / 8).max(1);
        icons::draw(&card.icon, c, (r.w - 8 * k) / 2, (r.h - 8 * k) / 2, k, t2, m.color);
    } else if r.w >= 2 * r.h {
        let k = (r.h / 8).max(1);
        icons::draw(&card.icon, c, 0, (r.h - 8 * k) / 2, k, t2, m.color);
        words(c, Rect { x: 8 * k + 1, w: r.w - 8 * k - 1, ..r }, &text, &card.motion, col, t2, time_left);
    } else if r.h >= 14 {
        let k = ((r.h - 6) / 8).min(r.w / 8).max(1);
        icons::draw(&card.icon, c, (r.w - 8 * k) / 2, 0, k, t2, m.color);
        words(c, Rect { y: 8 * k + 1, h: r.h - 8 * k - 1, ..r }, &text, &card.motion, col, t2, time_left);
    } else if t2 < time_left * 0.4 {
        let k = (r.w.min(r.h) / 8).max(1);
        icons::draw(&card.icon, c, (r.w - 8 * k) / 2, (r.h - 8 * k) / 2, k, t2, m.color);
    } else {
        words(c, r, &text, &card.motion, col, t2 - time_left * 0.4, time_left * 0.6);
    }
    if t < act {
        // The curtain opens over the finished picture
        let gone = (t / act * c.w as f32 / 2.0) as i32;
        for x in 0..c.w {
            let from_middle = if x < c.w / 2 { c.w / 2 - 1 - x } else { x - c.w / 2 };
            if from_middle >= gone {
                c.fill(Rect { x, y: 0, w: 1, h: c.h }, scale(m.color, if from_middle == gone { 1.0 } else if x % 3 == 0 { 0.35 } else { 0.6 }));
            }
        }
    }
}

/// The text of a moment with its motion
fn words(c: &mut Canvas, r: Rect, text: &str, motion: &str, col: Rgb, t: f32, secs: f32) {
    if text.is_empty() || r.w < 1 || r.h < 5 {
        return;
    }
    let number: Option<i64> = text.parse().ok();
    let shown = match (motion, number) {
        ("count", Some(n)) => {
            let k = (t / 0.9).min(1.0);
            ((n as f32 * (1.0 - (1.0 - k).powi(3))).round() as i64).to_string()
        }
        ("type", _) => text.chars().take((t * 9.0) as usize + 1).collect(),
        _ => text.to_string(),
    };
    // Without a free row above and below, the wave is only one of light
    let wave = if r.h >= 9 { 1.2 } else { 0.0 };
    let paint = |i: usize, x: i32| -> Option<(Rgb, i32)> {
        match motion {
            "wave" => Some((mix(col, WHITE, 0.35 * (t * 5.0 - i as f32 * 0.8).sin().max(0.0)), ((t * 6.0 - i as f32 * 0.9).sin() * wave).round() as i32)),
            "rainbow" => Some((hue(x as f32 * 0.035 - t * 0.6, 1.0), 0)),
            // At most two changes a second
            "blink" => (t.fract() < 0.6).then_some((col, 0)),
            _ => Some((col, 0)),
        }
    };
    // The face is chosen for the whole text, so counting and typing do not jump
    let Some(mut f) = fit(text, r.w, r.h - if motion == "wave" && r.h >= 9 { 2 } else { 0 }) else {
        if let Some((rows, f)) = split_rows(text, r.w, r.h) {
            let n = rows.len() as i32;
            for (i, row) in rows.iter().enumerate() {
                let y = r.y + (r.h - n * (f.height() + 1) + 1) / 2 + i as i32 * (f.height() + 1);
                c.text(r, r.x + (r.w - f.width(row)) / 2, y, row, f, &paint);
            }
        } else {
            c.scroll(r, text, t, secs * 0.95, &paint);
        }
        return;
    };
    if motion == "scroll" && r.w > 12 && text.contains(' ') {
        c.scroll(r, text, t, secs * 0.95, &paint);
        return;
    }
    let mut x = r.x + (r.w - f.width(&shown)) / 2;
    let mut y = r.y + (r.h - f.height()) / 2;
    match motion {
        "type" => x = r.x + (r.w - f.width(text)) / 2,
        "scroll" => {
            let k = 1.0 - (1.0 - (t / 0.5).min(1.0)).powi(3);
            x += ((1.0 - k) * r.w as f32) as i32;
        }
        "drop" => {
            let k = (t / 0.55).min(1.0);
            let bounce = if k < 0.6 { 1.0 - (k / 0.6).powi(2) } else { 0.18 * ((k - 0.6) / 0.4 * std::f32::consts::PI).sin() };
            y -= (bounce * (r.h as f32 + 2.0)).round() as i32;
        }
        "shake" => {
            let k = (1.0 - t / 0.9).max(0.0) * 2.4;
            x += ((t * 38.0).sin() * k).round() as i32;
            y += ((t * 31.0).cos() * k * 0.5).round() as i32;
        }
        "pop" if t < 0.3 => {
            // Smaller sizes first; one that is already the smallest comes up from the dark
            let k = t / 0.3;
            let (sx, sy) = (((f.sx as f32 * k) as i32).max(1), ((f.sy as f32 * k) as i32).max(1));
            let small = Face { sx, sy, ..f };
            f = small;
            x = r.x + (r.w - f.width(&shown)) / 2;
            y = r.y + (r.h - f.height()) / 2;
            c.text(r, x, y, &shown, f, &|_, _| Some((mix(WHITE, col, k), 0)));
            return;
        }
        "slots" => {
            slots(c, r, x, y, &shown, f, col, t, secs);
            return;
        }
        _ => {}
    }
    c.text(r, x, y, &shown, f, &paint);
}

/// The words on lines of their own, when that fits without scrolling
fn split_rows(text: &str, w: i32, h: i32) -> Option<(Vec<String>, Face)> {
    let max = (h + 1) / 6;
    let mut rows: Vec<String> = Vec::new();
    for word in text.split_whitespace() {
        match rows.last_mut() {
            Some(row) if fit(&format!("{} {}", row, word), w, 5).is_some() => {
                row.push(' ');
                row.push_str(word);
            }
            _ => rows.push(word.into()),
        }
    }
    if rows.len() < 2 || rows.len() as i32 > max {
        return None;
    }
    let room = (h + 1) / rows.len() as i32 - 1;
    // One size for all lines
    let f = rows.iter().map(|row| fit(row, w, room)).collect::<Option<Vec<_>>>()?.into_iter().min_by_key(|f| (f.height(), f.sx))?;
    rows.iter().all(|row| f.font.has(row) && f.width(row) <= w).then_some((rows, f))
}

/// Every letter is a reel; they stop one after the other, then the line flashes
#[allow(clippy::too_many_arguments)]
fn slots(c: &mut Canvas, r: Rect, x: i32, y: i32, text: &str, f: Face, col: Rgb, t: f32, secs: f32) {
    let n = text.chars().count().max(1);
    let each = (secs * 0.5 / n as f32).min(0.75);
    let reels = if f.font.has("0123456789") && text.chars().all(|ch| ch.is_ascii_digit()) { "0123456789" } else { "ADT7X" };
    let mut cx = x;
    for (i, ch) in text.chars().enumerate() {
        let one = ch.to_string();
        let w = f.width(&one);
        let stop = each * (i + 1) as f32;
        let window = Rect { x: cx, y: r.y, w, h: r.h };
        if t >= stop {
            let hit = 1.0 - ((t - stop) / 0.4).min(1.0);
            c.text(window, cx, y, &one, f, &|_, _| Some((mix(col, WHITE, hit), 0)));
        } else {
            let pitch = (f.height() + 2) as f32;
            let pos = (stop - t) * 11.0 / f.sy.max(1) as f32 * 1.2;
            for k in -2..=2 {
                let slot = pos.floor() as i64 + k;
                let sign = if slot == 0 { one.clone() } else { reels.chars().nth((slot + i as i64 * 3).rem_euclid(reels.len() as i64) as usize).map(String::from).unwrap_or_default() };
                let yy = y + ((pos - slot as f32) * pitch).round() as i32;
                c.text(window, cx + (w - f.width(&sign)) / 2, yy, &sign, f, &|_, _| Some((scale(WHITE, 0.45), 0)));
            }
        }
        cx += w + f.sx;
    }
    let all = each * n as f32;
    if t > all && t < all + 1.2 {
        let glow = ((t - all) * 9.0).sin().max(0.0) * 0.5;
        for x in 0..c.w {
            c.add(x, 0, scale(col, glow));
            c.add(x, c.h - 1, scale(col, glow));
        }
    }
}

/// Upright only when the wiring is set right: red arrow up in the top left, "R" for right, a white corner
fn wiring_picture(c: &mut Canvas, kind: u8, t: f32) {
    if kind == 2 {
        return; // drawn in chain order by the caller (path_frame)
    }
    let r = c.full();
    for y in 0..r.h {
        for x in 0..r.w {
            if x == 0 || y == 0 || x == r.w - 1 || y == r.h - 1 {
                c.set(x, y, [0.0, 26.0, 60.0]);
            }
        }
    }
    // Both signs fit from 8 LEDs wide: a mirrored matrix shows only by the R
    let s = (r.h / 8).min(r.w / 10).max(1);
    let edge = if r.w >= 10 * s { s } else { 0 };
    const ARROW: [&str; 5] = ["..1..", ".111.", "11111", "..1..", "..1.."];
    let lift = if t.fract() < 0.5 { 0 } else { 1 };
    for (y, row) in ARROW.iter().enumerate() {
        for (x, ch) in row.bytes().enumerate() {
            if ch == b'1' {
                c.fill(Rect { x: edge + x as i32 * s, y: s + lift + y as i32 * s, w: s, h: s }, [255.0, 60.0, 40.0]);
            }
        }
    }
    if r.w >= 8 * s {
        let f = Face { font: Font::Tiny, sx: s, sy: s };
        c.text(r, r.w - edge - 3 * s, s, "R", f, &|_, _| Some(([40.0, 220.0, 90.0], 0)));
    }
    c.set(0, 0, WHITE);
}

/// Setting up the wiring: the chain lights up LED by LED, the first one white. In LED order.
pub fn path_frame(count: usize, t: f32, brightness: f32) -> Vec<u8> {
    let run = (count as f32 / 40.0).clamp(4.0, 14.0);
    let head = ((t % (run + 1.0)) / run * count as f32) as usize;
    (0..count)
        .flat_map(|i| {
            let c = if i == 0 {
                WHITE
            } else if i > head {
                [0.0; 3]
            } else {
                scale(hue(i as f32 / count as f32 * 0.8, 1.0), if head - i < 4 { 1.0 } else { 0.35 })
            };
            c.map(|v| (v * brightness) as u8)
        })
        .collect()
}
