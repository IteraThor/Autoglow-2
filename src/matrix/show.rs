//! What one matrix shows: pages that take turns while someone throws or nobody plays, and a picture for every
//! moment of the game. Also the ready-made shows and matrix_shows.json, where each matrix keeps its own.

use super::acts::ACTS;
use super::backgrounds::BACKGROUNDS;
use super::canvas::hex;
use super::icons::ICONS;
use super::looks::looks;
use crate::storage::{pretty_json, read_json_file, write_atomic};
use log::warn;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// id, name
pub const PAGES: [(&str, &str); 13] = [
    ("auto", "Everything"),
    ("score", "Score"),
    ("versus", "Both scores"),
    ("visit", "This visit"),
    ("checkout", "Checkout"),
    ("name", "Name"),
    ("average", "Average"),
    ("legs", "Legs"),
    ("race", "Race to zero"),
    ("board", "Dartboard"),
    ("clock", "Clock"),
    ("text", "Your text"),
    ("art", "Picture only"),
];
/// Pages that need no game
pub const IDLE_PAGES: [&str; 3] = ["clock", "text", "art"];

pub const MOTIONS: [(&str, &str); 11] = [
    ("still", "Still"),
    ("scroll", "Scroll"),
    ("pop", "Zoom in"),
    ("drop", "Drop in"),
    ("shake", "Shake"),
    ("wave", "Wave"),
    ("rainbow", "Rainbow"),
    ("blink", "Blink"),
    ("type", "Typewriter"),
    ("count", "Count up"),
    ("slots", "Slot machine"),
];

/// id, name, group, how much it matters (a lower one never cuts a higher one short; from 2 they wait for each other)
pub const MOMENTS: [(&str, &str, &str, u8); 19] = [
    ("game_start", "Game on", "match", 3),
    ("bull_off", "Bull-off", "match", 2),
    ("turn", "Next player", "match", 1),
    ("finish", "Can finish", "match", 1),
    ("takeout", "Pulling darts", "match", 1),
    ("leg_won", "Leg won", "match", 4),
    ("match_won", "Match won", "match", 5),
    ("single", "Single", "darts", 0),
    ("double", "Double", "darts", 0),
    ("triple", "Triple", "darts", 0),
    ("bull", "Bull", "darts", 0),
    ("miss", "Miss", "darts", 0),
    ("bust", "Bust", "darts", 2),
    ("s26", "26", "visits", 2),
    ("s60", "60 or more", "visits", 1),
    ("ton", "100 or more", "visits", 2),
    ("ton40", "140 or more", "visits", 2),
    ("s180", "180", "visits", 3),
    ("madhouse", "Madhouse", "visits", 1),
];

pub fn priority(moment: &str) -> u8 {
    MOMENTS.iter().find(|m| m.0 == moment).map_or(2, |m| m.3)
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Card {
    pub on: bool,
    pub bg: String,
    pub icon: String,
    /// Plays first, then the text comes in
    pub act: String,
    pub text: String,
    pub motion: String,
    /// "player" or "#rrggbb"
    pub color: String,
    pub secs: f64,
}

impl Default for Card {
    fn default() -> Card {
        card("none", "none", "none", "", "still", "player", 1.5)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Page {
    pub kind: String,
    pub secs: f64,
    pub color: String,
    pub bg: String,
    pub text: String,
}

impl Default for Page {
    fn default() -> Page {
        page("auto", 8.0, "player", "none", "")
    }
}

/// An own picture for one visit score
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ScoreRule {
    pub score: i64,
    pub card: Card,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Show {
    /// The ready-made show it started from
    pub preset: String,
    pub brightness: i64,
    pub turn: Vec<Page>,
    pub idle_on: bool,
    pub idle: Vec<Page>,
    pub moments: BTreeMap<String, Card>,
    pub scores: Vec<ScoreRule>,
}

impl Default for Show {
    fn default() -> Show {
        preset("darts")
    }
}

pub fn card(bg: &str, icon: &str, act: &str, text: &str, motion: &str, color: &str, secs: f64) -> Card {
    Card { on: true, bg: bg.into(), icon: icon.into(), act: act.into(), text: text.into(), motion: motion.into(), color: color.into(), secs }
}

fn page(kind: &str, secs: f64, color: &str, bg: &str, text: &str) -> Page {
    Page { kind: kind.into(), secs, color: color.into(), bg: bg.into(), text: text.into() }
}

/// id, name
pub const PRESETS: [(&str, &str); 7] =
    [("darts", "Dart arena"), ("arcade", "Arcade"), ("tv", "TV broadcast"), ("party", "Party"), ("calm", "Score only"), ("xmas", "Christmas"), ("spooky", "Halloween")];

pub fn preset(id: &str) -> Show {
    let mut m: BTreeMap<String, Card> = [
        ("game_start", card("warp", "target", "countdown", "GAME ON", "pop", "#22d3ee", 4.5)),
        ("bull_off", card("none", "target", "none", "BULL", "wave", "#ef4444", 4.0)),
        ("turn", card("scan", "none", "none", "{name}", "scroll", "player", 1.8)),
        ("finish", Card { on: false, ..card("none", "target", "none", "{checkout}", "scroll", "#22c55e", 2.5) }),
        ("takeout", card("none", "hand", "none", "{total}", "count", "player", 2.5)),
        ("leg_won", card("fireworks", "crown", "curtain", "{name} WINS THE LEG", "scroll", "player", 6.5)),
        ("match_won", card("fireworks", "trophy", "rocket", "{name} WINS", "scroll", "#ffc400", 10.0)),
        ("single", card("none", "none", "none", "{dart}", "still", "player", 0.9)),
        ("double", card("none", "none", "none", "{dart}", "pop", "#22c55e", 1.2)),
        ("triple", card("shockwave", "none", "none", "{dart}", "pop", "#f97316", 1.3)),
        ("bull", card("shockwave", "none", "dart", "{dart}", "pop", "#ef4444", 2.4)),
        ("miss", card("none", "wall", "none", "0", "shake", "#94a3b8", 1.2)),
        ("bust", card("none", "bomb", "none", "BUST", "shake", "#ef4444", 2.5)),
        ("s26", card("none", "coffee", "none", "26", "wave", "#d97706", 2.8)),
        ("s60", Card { on: false, ..card("bars", "none", "none", "{total}", "count", "player", 2.0) }),
        ("ton", card("fire", "none", "rocket", "{total}", "count", "#f97316", 3.5)),
        ("ton40", card("lightning", "none", "meteor", "{total}", "pop", "#a855f7", 4.0)),
        ("s180", card("fireworks", "none", "none", "180", "slots", "#ffc400", 6.0)),
        ("madhouse", Card { on: false, ..card("lightning", "ghost", "none", "D1", "shake", "#a855f7", 2.2) }),
    ]
    .into_iter()
    .map(|(k, c)| (k.to_string(), c))
    .collect();
    let mut show = Show {
        preset: id.into(),
        brightness: 40,
        turn: vec![page("auto", 8.0, "player", "none", "")],
        idle_on: true,
        idle: vec![page("clock", 12.0, "#22d3ee", "none", ""), page("art", 8.0, "#22d3ee", "plasma", ""), page("text", 9.0, "#ffffff", "none", "DARTS?"), page("art", 8.0, "#ef4444", "board", "")],
        moments: BTreeMap::new(),
        scores: Vec::new(),
    };
    let mut set = |k: &str, c: Card| {
        m.insert(k.into(), c);
    };
    match id {
        // The first look of every moment; singles stay quick
        "darts" => {
            show.idle = vec![page("clock", 12.0, "#22d3ee", "none", ""), page("art", 8.0, "#ef4444", "board", ""), page("text", 9.0, "#ffffff", "none", "DARTS?")];
            for (id, ..) in MOMENTS {
                let c = looks(id).into_iter().next().map(|l| l.1).unwrap_or_default();
                let on = !["finish", "s60", "madhouse"].contains(&id);
                set(id, Card { on, ..c });
            }
            set("single", card("none", "none", "none", "{dart}", "pop", "player", 1.0));
        }
        "tv" => {
            show.turn = vec![page("auto", 10.0, "player", "none", ""), page("versus", 5.0, "player", "none", ""), page("average", 3.0, "player", "none", "")];
            show.idle = vec![page("clock", 20.0, "#ffffff", "none", ""), page("art", 8.0, "#3b82f6", "aurora", "")];
            set("game_start", card("none", "target", "none", "GAME ON", "drop", "#ffffff", 3.0));
            set("turn", card("none", "none", "curtain", "{name}", "still", "player", 2.0));
            set("finish", card("none", "none", "none", "{checkout}", "scroll", "#22c55e", 3.0));
            set("triple", card("none", "none", "none", "{dart}", "pop", "player", 1.1));
            set("bull", card("none", "target", "none", "{dart}", "pop", "#ef4444", 1.6));
            set("miss", card("none", "none", "none", "0", "still", "#94a3b8", 0.9));
            set("bust", card("none", "cross", "none", "BUST", "drop", "#ef4444", 2.2));
            set("s26", card("none", "none", "none", "26", "still", "player", 1.5));
            set("ton", card("scan", "none", "none", "{total}", "count", "player", 2.5));
            set("ton40", card("shockwave", "none", "none", "{total}", "count", "player", 3.0));
            set("s180", card("shockwave", "none", "none", "180", "slots", "#ffc400", 5.0));
        }
        "party" => {
            show.idle = vec![page("art", 10.0, "#ec4899", "rainbow", ""), page("text", 8.0, "#ffffff", "plasma", "DARTS TIME"), page("art", 10.0, "#ec4899", "bars", ""), page("clock", 8.0, "#ffffff", "lava", "")];
            set("turn", card("rainbow", "none", "none", "{name}", "scroll", "player", 2.2));
            set("single", card("confetti", "none", "none", "{dart}", "drop", "player", 1.0));
            set("double", card("spiral", "none", "none", "{dart}", "pop", "#22c55e", 1.4));
            set("triple", card("plasma", "none", "none", "{dart}", "pop", "#f97316", 1.5));
            set("miss", card("none", "sad", "none", "OOPS", "shake", "#3b82f6", 1.8));
            set("bust", card("none", "skull", "none", "BUST", "shake", "#ef4444", 3.0));
            set("s26", card("none", "coffee", "none", "BREAKFAST", "scroll", "#d97706", 4.0));
            set("s60", card("bars", "none", "none", "{total}", "count", "player", 2.2));
            set("ton", card("confetti", "none", "rocket", "{total}", "rainbow", "#ec4899", 4.0));
            set("ton40", card("lava", "none", "meteor", "{total}", "wave", "#a855f7", 4.5));
            set("madhouse", card("lightning", "ghost", "none", "D1", "shake", "#a855f7", 2.2));
            set("match_won", card("confetti", "beer", "rocket", "{name} WINS", "rainbow", "#ffc400", 12.0));
        }
        "calm" => {
            show.idle = vec![page("clock", 60.0, "#94a3b8", "none", "")];
            show.idle_on = false;
            for k in ["bull_off", "turn", "takeout", "single", "double", "triple", "bull", "miss", "s26"] {
                if let Some(c) = m.get_mut(k) {
                    c.on = false;
                }
            }
            for (k, text) in [("game_start", "GAME ON"), ("bust", "BUST"), ("ton", "{total}"), ("ton40", "{total}"), ("s180", "180"), ("leg_won", "{name}"), ("match_won", "{name} WINS")] {
                m.insert(k.into(), card("none", "none", "none", text, "still", if k == "bust" { "#ef4444" } else { "player" }, 2.5));
            }
        }
        "xmas" => {
            show.idle = vec![page("art", 10.0, "#ffffff", "snow", ""), page("text", 10.0, "#ef4444", "snow", "MERRY CHRISTMAS"), page("clock", 10.0, "#22c55e", "snow", "")];
            set("game_start", card("snow", "star", "none", "HO HO HO", "scroll", "#ef4444", 4.0));
            set("turn", card("snow", "none", "none", "{name}", "scroll", "player", 2.0));
            set("miss", card("snow", "none", "none", "0", "still", "#94a3b8", 1.2));
            set("ton", card("snow", "star", "none", "{total}", "count", "#22c55e", 3.5));
            set("ton40", card("snow", "star", "meteor", "{total}", "wave", "#ffc400", 4.0));
            set("s180", card("fireworks", "star", "none", "180", "slots", "#ef4444", 6.0));
        }
        "spooky" => {
            show.idle = vec![page("art", 10.0, "#f97316", "fire", ""), page("text", 8.0, "#f97316", "none", "BOO!"), page("clock", 10.0, "#a855f7", "none", "")];
            set("game_start", card("lightning", "skull", "none", "GAME ON", "shake", "#f97316", 4.0));
            set("miss", card("none", "ghost", "none", "BOO!", "wave", "#e2e8f0", 1.6));
            set("bust", card("lightning", "skull", "none", "R.I.P.", "shake", "#a855f7", 3.0));
            set("ton40", card("fire", "skull", "none", "{total}", "drop", "#f97316", 4.0));
            set("madhouse", card("lightning", "ghost", "none", "D1", "shake", "#a855f7", 2.2));
        }
        _ => {}
    }
    show.moments = m;
    show
}

fn one_of<const N: usize>(list: &[(&str, &str); N], v: &mut String) {
    if !list.iter().any(|x| x.0 == v) {
        *v = list[0].0.into();
    }
}

fn colour(v: &mut String) {
    if v != "player" && hex(v).is_none() {
        *v = "player".into();
    }
}

fn text(v: &mut String) {
    *v = v.chars().filter(|c| !c.is_control()).take(80).collect();
}

fn secs(v: &mut f64, lo: f64, hi: f64, usual: f64) {
    *v = if v.is_finite() { v.clamp(lo, hi) } else { usual };
}

impl Card {
    fn clean(&mut self) {
        one_of(&BACKGROUNDS, &mut self.bg);
        if !ICONS.iter().any(|i| i.0 == self.icon) {
            self.icon = "none".into();
        }
        if !ACTS.iter().any(|a| a.0 == self.act) {
            self.act = "none".into();
        }
        one_of(&MOTIONS, &mut self.motion);
        colour(&mut self.color);
        text(&mut self.text);
        secs(&mut self.secs, 0.5, 20.0, 2.0);
    }
}

impl Show {
    /// Unknown choices back to a known one, everything within its limits
    pub fn cleaned(mut self) -> Show {
        one_of(&PRESETS, &mut self.preset);
        self.brightness = self.brightness.clamp(1, 100);
        for p in self.turn.iter_mut().chain(self.idle.iter_mut()) {
            one_of(&PAGES, &mut p.kind);
            one_of(&BACKGROUNDS, &mut p.bg);
            colour(&mut p.color);
            text(&mut p.text);
            secs(&mut p.secs, 1.0, 120.0, 8.0);
        }
        self.idle.retain(|p| IDLE_PAGES.contains(&p.kind.as_str()));
        self.turn.truncate(12);
        self.idle.truncate(12);
        if self.turn.is_empty() {
            self.turn.push(Page::default());
        }
        if self.idle.is_empty() {
            self.idle.push(page("clock", 12.0, "#22d3ee", "none", ""));
        }
        // Every moment there is, and no other
        let mut all = preset(&self.preset).moments;
        for (k, c) in all.iter_mut() {
            if let Some(own) = self.moments.remove(k) {
                *c = own;
            }
            c.clean();
        }
        self.moments = all;
        self.scores.retain(|r| (0..=180).contains(&r.score));
        self.scores.truncate(20);
        for r in self.scores.iter_mut() {
            r.card.clean();
        }
        self
    }

    pub fn from_value(v: &Value) -> Option<Show> {
        serde_json::from_value::<Show>(v.clone()).ok().map(Show::cleaned)
    }
}

/// matrix_shows.json: "ip|segment id" -> its show
pub struct ShowStorage {
    path: PathBuf,
    shows: Mutex<BTreeMap<String, Arc<Show>>>,
}

pub fn key(ip: &str, seg: i64) -> String {
    format!("{}|{}", ip.trim(), seg)
}

impl ShowStorage {
    pub fn new(path: PathBuf) -> ShowStorage {
        let mut shows = BTreeMap::new();
        for (k, v) in read_json_file(&path).unwrap_or_default() {
            match Show::from_value(&v) {
                Some(s) => {
                    shows.insert(k, Arc::new(s));
                }
                None => warn!("Skipped an unreadable matrix show for {}", k),
            }
        }
        ShowStorage { path, shows: Mutex::new(shows) }
    }

    pub fn get(&self, key: &str) -> Arc<Show> {
        self.shows.lock().unwrap().get(key).cloned().unwrap_or_else(|| Arc::new(Show::default().cleaned()))
    }

    pub fn save(&self, key: &str, show: Show) -> bool {
        let mut all = self.shows.lock().unwrap();
        let mut next = all.clone();
        next.insert(key.into(), Arc::new(show));
        let v: serde_json::Map<String, Value> = next.iter().map(|(k, s)| (k.clone(), serde_json::to_value(s.as_ref()).unwrap_or_default())).collect();
        match write_atomic(&self.path, pretty_json(&Value::Object(v)).as_bytes()) {
            Ok(()) => {
                *all = next;
                true
            }
            Err(e) => {
                warn!("Could not save {}: {}", self.path.display(), e);
                false
            }
        }
    }
}
