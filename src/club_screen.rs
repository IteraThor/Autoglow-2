//! Club Stats: the club's numbers on a TV while no tournament runs (/club/live). What the TV shows
//! and how it looks, kept in studio/club_screen.json next to the Dashboard's settings, an optional
//! logo of its own, and "on all TVs now": a scene every TV holds until it is set back to the rotation.
//! The numbers come from the club PC (/api/club/showcase, src/club/showcase.rs); this file is only
//! the settings. web/js/features/club-stats.js edits them, web/studio/js/club.js shows them.

use crate::py::*;
use crate::storage::project_root;
use log::warn;
use regex::Regex;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

/// The scenes the TV rotates through, with their default seconds (per slide)
pub const SCENES: [(&str, i64); 11] = [
    ("leaders", 10), ("potm", 14), ("spotlight", 14), ("records", 12), ("rivalry", 12), ("fire", 12),
    ("counters", 10), ("heatmap", 12), ("results", 10), ("milestones", 12), ("fun", 10),
];
/// Leaderboard stats, one slide each
pub const LEADER_STATS: [&str; 13] = [
    "average", "first9", "checkout_pct", "win_pct", "t180", "t140", "t100", "best_checkout", "best_leg", "rating", "treble_pct", "double_pct", "games",
];
/// What decides the player of the month
pub const POTM_STATS: [&str; 6] = ["average", "rating_gain", "wins", "win_pct", "t180", "games"];
/// The tiles a spotlight can show (four at most): the leaderboard stats and the fun counts
pub const TILE_STATS: [&str; 18] = [
    "average", "first9", "checkout_pct", "win_pct", "t180", "t140", "t100", "best_checkout", "best_leg", "rating", "treble_pct", "double_pct", "games",
    "bnb", "busts", "bullseye", "offboard", "shanghai",
];
pub const RECORDS: [&str; 6] = ["checkout", "best_leg", "t180", "average", "first9", "streak"];
pub const FIRE: [&str; 3] = ["rating", "streak", "jump"];
pub const COUNTERS: [&str; 6] = ["darts", "games", "t180", "tons", "checkouts", "legs"];
pub const MILESTONES: [&str; 5] = ["games", "first180", "t180", "darts", "tonplus"];
/// The fun stats, one slide each (src/club/showcase.rs counts them from every dart)
pub const FUN: [&str; 12] = [
    "bnb", "shanghai", "bed", "offboard", "busts", "madhouse", "double_trouble", "marathon", "neighbours", "bullseye", "bagnuts", "nightowl",
];
pub const PERIODS: [&str; 4] = ["week", "month", "season", "all"];
pub const LANGS: [&str; 3] = ["auto", "en", "de"];
pub const TICKER_ITEMS: [&str; 5] = ["records", "results", "milestones", "fun", "leaders"];
pub const TICKER_SPEEDS: [&str; 3] = ["slow", "normal", "fast"];
pub const TEXT_SIZES: [&str; 2] = ["normal", "large"];
const INACTIVE_WEEKS: [i64; 8] = [0, 1, 2, 3, 4, 6, 8, 12];
const MAX_TITLE: usize = 60;
const MAX_SUBTITLE: usize = 80;
const MAX_TICKER_TEXT: usize = 300;
const MAX_PICKED_PLAYERS: usize = 60;

fn dir() -> PathBuf {
    project_root().join("studio")
}
fn file() -> PathBuf {
    dir().join("club_screen.json")
}

static LOCK: Mutex<()> = Mutex::new(());
/// What every TV holds now: ("" = the rotation, or a scene id; a number that changes with every switch)
static HOLD: Mutex<(String, i64)> = Mutex::new((String::new(), 0));

static LOGO_RE: OnceLock<Regex> = OnceLock::new();
fn logo_re() -> &'static Regex {
    LOGO_RE.get_or_init(|| Regex::new(r"^club-logo-[a-f0-9]{6}\.(png|jpg|webp)$").unwrap())
}

/// The own logo by file name, never outside the studio folder
pub fn logo_path(name: &str) -> Option<PathBuf> {
    if !logo_re().is_match(name) {
        return None;
    }
    let p = dir().join(name);
    p.is_file().then_some(p)
}

fn pick(o: &Obj, key: &str, allowed: &[&str], default: &str) -> String {
    let v = get_str(o, key, default);
    if allowed.contains(&v.as_str()) { v } else { default.to_string() }
}

fn text(o: &Obj, key: &str, max: usize) -> String {
    get_str(o, key, "").trim().chars().take(max).collect()
}

/// A list of choices: known ones, each once, in the order given, at most `max`; the default when missing
fn subset(o: &Obj, key: &str, allowed: &[&str], default: &[&str], max: usize) -> Vec<String> {
    let Some(list) = o.get(key).and_then(Value::as_array) else {
        return default.iter().map(|s| s.to_string()).collect();
    };
    let mut out: Vec<String> = Vec::new();
    for v in list.iter().filter_map(Value::as_str) {
        if allowed.contains(&v) && !out.iter().any(|x| x == v) && out.len() < max {
            out.push(v.to_string());
        }
    }
    out
}

/// Every field checked, unknown ones dropped, missing ones at their default
pub fn clean(v: Option<&Value>) -> Obj {
    let empty = Obj::new();
    let o = v.and_then(Value::as_object).unwrap_or(&empty);
    let accent = get_str(o, "accent", "");
    let hex = accent.len() == 7 && accent.starts_with('#') && accent[1..].chars().all(|c| c.is_ascii_hexdigit());
    let logo = get_str(o, "logo", "");
    // Each scene once, in the order given; scenes not given keep their default at the end
    let mut scenes: Vec<Value> = Vec::new();
    for s in arr(o.get("scenes")).iter().filter_map(Value::as_object) {
        let id = get_str(s, "id", "");
        let Some((_, secs)) = SCENES.iter().find(|(n, _)| *n == id) else { continue };
        if scenes.iter().any(|x| x["id"] == id.as_str()) {
            continue;
        }
        scenes.push(json!({"id": id, "secs": clamp(safe_int(s.get("secs"), *secs), 4, 60), "on": get_bool(s, "on", true)}));
    }
    for (id, secs) in SCENES {
        if !scenes.iter().any(|x| x["id"] == id) {
            scenes.push(json!({"id": id, "secs": secs, "on": true}));
        }
    }
    let empty_items = Obj::new();
    let items_in = o.get("ticker_items").and_then(Value::as_object).unwrap_or(&empty_items);
    let mut items = Obj::new();
    for k in TICKER_ITEMS {
        items.insert(k.into(), Value::Bool(get_bool(items_in, k, true)));
    }
    let ticker_text: String = get_str(o, "ticker_text", "")
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
        .chars()
        .take(MAX_TICKER_TEXT)
        .collect();
    let id_re = Regex::new(r"^[a-f0-9]{12}$").unwrap();
    let mut picked: Vec<String> = Vec::new();
    for id in arr(o.get("spotlight_players")).iter().filter_map(Value::as_str) {
        if id_re.is_match(id) && !picked.iter().any(|x| x == id) && picked.len() < MAX_PICKED_PLAYERS {
            picked.push(id.to_string());
        }
    }
    let weeks = safe_int(o.get("inactive_weeks"), 4);
    let weeks = if INACTIVE_WEEKS.contains(&weeks) { weeks } else { 4 };
    crate::obj! {
        // Its own look, used when the look is not the same everywhere (src/look.rs)
        "theme" => pick(o, "theme", &crate::studio::THEMES, "arena"),
        "accent" => if hex { accent.to_lowercase() } else { String::new() },
        "lang" => pick(o, "lang", &LANGS, "auto"),
        "title" => text(o, "title", MAX_TITLE),
        "subtitle" => text(o, "subtitle", MAX_SUBTITLE),
        // "" none, "event" the Dashboard's event logo, else an own picture
        "logo" => if logo == "event" || logo_re().is_match(&logo) { logo } else { String::new() },
        "clock" => get_bool(o, "clock", true),
        "photos" => get_bool(o, "photos", true),
        "scenes" => scenes,
        "leaders_stats" => subset(o, "leaders_stats", &LEADER_STATS, &["average", "t180", "checkout_pct", "best_checkout"], LEADER_STATS.len()),
        "leaders_period" => pick(o, "leaders_period", &PERIODS, "month"),
        "leaders_rows" => clamp(safe_int(o.get("leaders_rows"), 8), 3, 10),
        "potm_stat" => pick(o, "potm_stat", &POTM_STATS, "average"),
        "potm_period" => pick(o, "potm_period", &["month", "last_month"], "month"),
        "spotlight_players" => picked,
        "spotlight_count" => clamp(safe_int(o.get("spotlight_count"), 2), 1, 6),
        "spotlight_period" => pick(o, "spotlight_period", &PERIODS, "season"),
        "spotlight_tiles" => subset(o, "spotlight_tiles", &TILE_STATS, &["average", "checkout_pct", "t180", "best_checkout"], 4),
        "spotlight_form" => get_bool(o, "spotlight_form", true),
        "spotlight_heat" => get_bool(o, "spotlight_heat", true),
        "records_list" => subset(o, "records_list", &RECORDS, &["checkout", "best_leg", "t180", "average", "streak"], RECORDS.len()),
        "records_period" => pick(o, "records_period", &["season", "all"], "all"),
        "rivalry_mode" => pick(o, "rivalry_mode", &["most", "closest"], "most"),
        "rivalry_period" => pick(o, "rivalry_period", &["month", "season", "all"], "all"),
        "fire_items" => subset(o, "fire_items", &FIRE, &FIRE, FIRE.len()),
        "fire_period" => pick(o, "fire_period", &["week", "month"], "week"),
        "counters_items" => subset(o, "counters_items", &COUNTERS, &["darts", "t180", "games"], COUNTERS.len()),
        "counters_period" => pick(o, "counters_period", &PERIODS, "month"),
        "heat_period" => pick(o, "heat_period", &PERIODS, "month"),
        "results_count" => clamp(safe_int(o.get("results_count"), 6), 2, 8),
        "milestones_items" => subset(o, "milestones_items", &MILESTONES, &MILESTONES, MILESTONES.len()),
        "fun_items" => subset(o, "fun_items", &FUN, &FUN, FUN.len()),
        "fun_count" => clamp(safe_int(o.get("fun_count"), 3), 1, FUN.len() as i64),
        "fun_period" => pick(o, "fun_period", &PERIODS, "month"),
        "inactive_weeks" => weeks,
        "min_games" => clamp(safe_int(o.get("min_games"), crate::club::stats::MIN_GAMES as i64), 1, 10),
        "ticker" => get_bool(o, "ticker", true),
        "ticker_speed" => pick(o, "ticker_speed", &TICKER_SPEEDS, "normal"),
        "ticker_items" => items,
        "ticker_text" => ticker_text,
        "text" => pick(o, "text", &TEXT_SIZES, "normal"),
        "calm" => get_bool(o, "calm", false),
        "safe" => clamp(safe_int(o.get("safe"), 0), 0, 5),
    }
}

pub fn load() -> Obj {
    match std::fs::read_to_string(file()) {
        Ok(t) => match serde_json::from_str::<Value>(&t) {
            Ok(v) => clean(Some(&v)),
            Err(e) => {
                warn!("Could not read {}: {}", file().display(), e);
                clean(None)
            }
        },
        Err(_) => clean(None),
    }
}

/// Merge the changed fields into the stored settings
pub fn save(changes: &Obj) -> Result<Obj, String> {
    let _g = LOCK.lock().unwrap();
    let old = load();
    let mut merged = old.clone();
    for (k, v) in changes {
        // The ticker's highlights: only the ones sent change
        if k == "ticker_items" {
            if let (Some(Value::Object(o)), Some(n)) = (merged.get_mut("ticker_items"), v.as_object()) {
                for (pk, pv) in n {
                    o.insert(pk.clone(), pv.clone());
                }
                continue;
            }
        }
        merged.insert(k.clone(), v.clone());
    }
    let new = clean(Some(&Value::Object(merged)));
    let buf = serde_json::to_vec_pretty(&new).map_err(|e| e.to_string())?;
    crate::storage::write_atomic(&file(), &buf).map_err(|e| e.to_string())?;
    // A replaced or removed own logo leaves no file behind, unless a saved event preset still shows it
    let old_logo = get_str(&old, "logo", "");
    if old_logo != get_str(&new, "logo", "") {
        prune(&[old_logo]);
    }
    Ok(new)
}

/// Delete own logo files nothing uses any more (the live settings or a stored event preset)
pub fn prune(candidates: &[String]) {
    let mut used = crate::event_presets::stored_club_logos();
    used.insert(get_str(&load(), "logo", ""));
    for c in candidates.iter().filter(|c| !used.contains(*c)) {
        if let Some(p) = logo_path(c) {
            let _ = std::fs::remove_file(p);
        }
    }
}

/// Store an uploaded logo and make it the Club Stats logo
pub fn set_logo(data: &[u8]) -> Result<Obj, String> {
    let ext = crate::studio::picture_type(data)?;
    let name = format!("club-logo-{}.{}", hex::encode(rand::random::<[u8; 3]>()), ext);
    crate::storage::write_atomic(&dir().join(&name), data).map_err(|e| e.to_string())?;
    save(&crate::obj! {"logo" => name})
}

/// An event preset's part: all of it (nothing here belongs to the PC)
pub fn preset_part(v: Option<&Value>) -> Obj {
    clean(v)
}

pub fn hold() -> Value {
    let g = HOLD.lock().unwrap();
    json!({"scene": g.0, "id": g.1})
}

pub fn set_hold(scene: &str) -> Result<Value, String> {
    if !scene.is_empty() && !SCENES.iter().any(|(id, _)| *id == scene) {
        return Err("Unknown scene".into());
    }
    {
        let mut g = HOLD.lock().unwrap();
        g.0 = scene.to_string();
        g.1 += 1;
    }
    Ok(hold())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_keeps_known_values_and_fills_defaults() {
        let v = json!({"theme": "flap", "accent": "#FF8800", "safe": 9, "title": " Club night ", "logo": "../x.png", "lang": "fr",
            "scenes": [{"id": "fun", "secs": 2, "on": false}, {"id": "bogus"}, {"id": "fun"}], "extra": 1,
            "leaders_stats": ["t180", "bogus", "t180", "average"], "spotlight_tiles": ["average", "bnb", "t180", "games", "rating"],
            "inactive_weeks": 5, "min_games": 0, "spotlight_players": ["aaaaaaaaaaaa", "nope", "aaaaaaaaaaaa"], "fun_count": 99});
        let c = clean(Some(&v));
        assert_eq!(c["theme"], "arena");
        assert_eq!(c["accent"], "#ff8800");
        assert_eq!(c["safe"], 5);
        assert_eq!(c["title"], "Club night");
        assert_eq!(c["logo"], "");
        assert_eq!(c["lang"], "auto");
        assert!(c.get("extra").is_none());
        let ids: Vec<&str> = c["scenes"].as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap()).collect();
        assert_eq!(ids[0], "fun");
        assert_eq!(ids.len(), SCENES.len());
        assert_eq!(c["scenes"][0], json!({"id": "fun", "secs": 4, "on": false}));
        assert_eq!(c["leaders_stats"], json!(["t180", "average"]));
        // Four tiles at most
        assert_eq!(c["spotlight_tiles"], json!(["average", "bnb", "t180", "games"]));
        assert_eq!(c["inactive_weeks"], 4);
        assert_eq!(c["min_games"], 1);
        assert_eq!(c["spotlight_players"], json!(["aaaaaaaaaaaa"]));
        assert_eq!(c["fun_count"], FUN.len());
        assert_eq!(c["fun_items"].as_array().unwrap().len(), FUN.len());
    }

    #[test]
    fn clean_logo_and_empty_lists() {
        let c = clean(Some(&json!({"logo": "event", "fire_items": [], "inactive_weeks": 0})));
        assert_eq!(c["logo"], "event");
        // An empty list stays empty: that scene has nothing to show and is skipped
        assert_eq!(c["fire_items"], json!([]));
        assert_eq!(c["inactive_weeks"], 0);
        assert_eq!(clean(Some(&json!({"logo": "club-logo-a1b2c3.png"})))["logo"], "club-logo-a1b2c3.png");
        assert_eq!(clean(Some(&json!({"logo": "dashboard-logo-a1b2c3.png"})))["logo"], "");
    }

    #[test]
    fn hold_takes_only_known_scenes() {
        assert!(set_hold("champion").is_err());
        let a = set_hold("fun").unwrap();
        assert_eq!(a["scene"], "fun");
        let b = set_hold("").unwrap();
        assert_eq!(b["scene"], "");
        assert!(b["id"].as_i64().unwrap() > a["id"].as_i64().unwrap());
    }
}
