// The Studio player camera is off unless a match wants it: the lobby's "Player camera" switch
// (chrome_extension/tournament.js) turns it on, and it goes off again AFTER_MATCH seconds after the
// match ends, unless another match starts first. Switched on but no match starts: off after
// LOBBY_GRACE. The Studio page's own previews (?preview=1) and the Studio editor always get it.
// Kept in memory only: after a restart it is off.

use serde_json::{json, Value};
use std::sync::Mutex;

use crate::studio_camera::wall;

const AFTER_MATCH: f64 = 300.0;
const LOBBY_GRACE: f64 = 900.0;

struct Gate {
    on: bool,
    off_at: f64,
    live: bool,
    /// The player slot's camera on this computer ("" when it has none)
    cam: String,
}

static GATE: Mutex<Gate> = Mutex::new(Gate { on: false, off_at: 0.0, live: false, cam: String::new() });

pub fn set(on: bool) {
    let mut g = GATE.lock().unwrap();
    g.on = on;
    g.off_at = wall() + if g.live { AFTER_MATCH } else { LOBBY_GRACE };
    log::info!("Studio player camera switched {}", if on { "on" } else { "off" });
}

pub fn is_on() -> bool {
    GATE.lock().unwrap().on
}

/// For the lobby switch: whether there is a player camera at all, and whether it is on
pub fn view() -> Value {
    let g = GATE.lock().unwrap();
    json!({"configured": !g.cam.is_empty(), "on": g.on})
}

/// A camera stream that must follow the switch: the player camera, outside the Studio page
pub fn gated(cam_id: &str, preview: bool) -> bool {
    !preview && !cam_id.is_empty() && GATE.lock().unwrap().cam == cam_id
}

/// Every few seconds: whether a match runs on this board, and which camera the player slot uses
pub fn tick(live: bool, cam: String) {
    let mut g = GATE.lock().unwrap();
    let now = wall();
    g.live = live;
    g.cam = cam;
    if live {
        g.off_at = now + AFTER_MATCH;
    } else if g.on && now >= g.off_at {
        g.on = false;
        log::info!("Studio player camera off: no match for a while");
    }
}

/// Runs tick() for the life of the app
pub async fn run(state: crate::server::S) {
    let mut every = tokio::time::interval(std::time::Duration::from_secs(2));
    loop {
        every.tick().await;
        let live = state.engine.autodarts.as_ref().map_or(false, |ad| ad.active_match_id().is_some());
        let settings = state.studio.cached_settings();
        let p = &settings.get("cameras").cloned().unwrap_or_default()["player"];
        let cam = if p["kind"] == json!("server") { p["device_id"].as_str().unwrap_or("").to_string() } else { String::new() };
        // The same camera in both slots is the board camera too: never switched off
        let board = &settings.get("cameras").cloned().unwrap_or_default()["board"];
        let cam = if board["device_id"].as_str() == Some(cam.as_str()) { String::new() } else { cam };
        tick(live, cam);
    }
}
