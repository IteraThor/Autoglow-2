// Autodarts options, set in Settings › Autodarts and read by the AutoGlow Bridge
// (chrome_extension/players.js, content.js). Kept in tournament/lobby.json.
//   remove_holder: a new lobby starts without the account holder (Autodarts puts them in). Off by default.
//   hide_tournaments, hide_stats: Autodarts' own Tournaments and Stats items leave its menu. Off by default.
//   hide_player_card: the account holder's card (name, averages) leaves Autodarts' start page. Off by default.

use crate::storage::{project_root, write_atomic};
use serde_json::{json, Map, Value};
use std::path::PathBuf;

/// Every option; all off by default
pub const KEYS: [&str; 4] = ["remove_holder", "hide_tournaments", "hide_stats", "hide_player_card"];

fn file() -> PathBuf {
    project_root().join("tournament").join("lobby.json")
}

pub fn load() -> Value {
    let saved = std::fs::read_to_string(file()).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).unwrap_or_default();
    Value::Object(KEYS.iter().map(|k| (k.to_string(), json!(saved[*k].as_bool().unwrap_or(false)))).collect::<Map<_, _>>())
}

/// Stores the options `changes` names (true/false); the others keep their value
pub fn save(changes: &Value) -> std::io::Result<Value> {
    let mut v = load();
    for k in KEYS {
        if let Some(b) = changes.get(k).and_then(Value::as_bool) {
            v[k] = json!(b);
        }
    }
    if let Some(dir) = file().parent() {
        std::fs::create_dir_all(dir)?;
    }
    write_atomic(&file(), serde_json::to_string_pretty(&v).unwrap_or_default().as_bytes())?;
    log::info!("Autodarts options: {}", v);
    Ok(v)
}
