// Autodarts lobby options, set in Settings › Autodarts lobby and read by the AutoGlow Bridge
// (chrome_extension/players.js). Kept in tournament/lobby.json.
//   remove_holder: a new lobby starts without the account holder (Autodarts puts them in). Off by default.

use crate::storage::{project_root, write_atomic};
use serde_json::{json, Value};
use std::path::PathBuf;

fn file() -> PathBuf {
    project_root().join("tournament").join("lobby.json")
}

pub fn load() -> Value {
    let saved = std::fs::read_to_string(file()).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).unwrap_or_default();
    json!({"remove_holder": saved["remove_holder"].as_bool().unwrap_or(false)})
}

pub fn save(remove_holder: bool) -> std::io::Result<Value> {
    let v = json!({"remove_holder": remove_holder});
    if let Some(dir) = file().parent() {
        std::fs::create_dir_all(dir)?;
    }
    write_atomic(&file(), serde_json::to_string_pretty(&v).unwrap_or_default().as_bytes())?;
    log::info!("Lobby: account holder {} new lobbies", if remove_holder { "removed from" } else { "kept in" });
    Ok(v)
}
