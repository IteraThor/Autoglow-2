//! The Studio on a screen of this PC: a TV on the PC's HDMI port works always, without its browser or the
//! network. Chromium shows /studio/live full screen on the chosen monitor of the logged-in desktop and is
//! started again when it closes or AutoGlow restarts. The choice is kept in studio_screen.json.
//!
//! Monitors come from GNOME (Mutter's DisplayConfig over D-Bus) or KDE (kscreen-doctor). Chromium runs
//! through XWayland so it can be placed on a monitor (a Wayland window cannot choose its place).
//! AutoGlow runs as a system service without the desktop's environment: it is read from the user's
//! session manager (systemctl --user show-environment).

use crate::studio_render::{chromium, die_with_parent, no_translate_offer, port, which};
use log::{info, warn};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tokio::process::{Child, Command};

const CHECK_EVERY: Duration = Duration::from_secs(3);

struct State {
    file: PathBuf,
    /// The monitor's connector (DP-1, HDMI-A-1, ...) or None
    want: Option<String>,
    error: String,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);
static NOTIFY: OnceLock<tokio::sync::Notify> = OnceLock::new();

fn notify() -> &'static tokio::sync::Notify {
    NOTIFY.get_or_init(tokio::sync::Notify::new)
}

/// The desktop session's environment (DISPLAY, XAUTHORITY, D-Bus): AutoGlow's own when it has one
#[cfg(unix)]
fn uid() -> Option<u32> {
    // SAFETY: getuid cannot fail
    Some(unsafe { libc::getuid() })
}

#[cfg(not(unix))]
fn uid() -> Option<u32> {
    None
}

fn session_env() -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = ["DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR"]
        .iter()
        .filter_map(|k| std::env::var(k).ok().filter(|v| !v.is_empty()).map(|v| (k.to_string(), v)))
        .collect();
    if env.iter().any(|(k, _)| k == "DISPLAY") {
        return env;
    }
    let Some(uid) = uid() else { return env };
    let runtime = format!("/run/user/{}", uid);
    let bus = format!("unix:path={}/bus", runtime);
    env.retain(|(k, _)| k != "XDG_RUNTIME_DIR" && k != "DBUS_SESSION_BUS_ADDRESS");
    env.push(("XDG_RUNTIME_DIR".into(), runtime.clone()));
    env.push(("DBUS_SESSION_BUS_ADDRESS".into(), bus.clone()));
    if let Ok(o) = std::process::Command::new("systemctl").args(["--user", "show-environment"]).env("XDG_RUNTIME_DIR", &runtime).env("DBUS_SESSION_BUS_ADDRESS", &bus).output() {
        for line in String::from_utf8_lossy(&o.stdout).lines() {
            if let Some((k, v)) = line.split_once('=') {
                if ["DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY"].contains(&k) {
                    env.push((k.to_string(), v.to_string()));
                }
            }
        }
    }
    env
}

/// The logged-in desktop's monitors: {id (connector), name, x, y, width, height, primary} (blocking)
pub fn monitors() -> Result<Vec<Value>, String> {
    let env = session_env();
    if !env.iter().any(|(k, _)| k == "DISPLAY") {
        return Err("No desktop is logged in on this PC".into());
    }
    if which("busctl") {
        let out = std::process::Command::new("busctl")
            .args(["--user", "call", "org.gnome.Mutter.DisplayConfig", "/org/gnome/Mutter/DisplayConfig", "org.gnome.Mutter.DisplayConfig", "GetCurrentState", "--json=short"])
            .envs(env.iter().map(|(k, v)| (k.as_str(), v.as_str())))
            .output()
            .map_err(|e| e.to_string())?;
        if out.status.success() {
            let v: Value = serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())?;
            return Ok(gnome_monitors(&v["data"]));
        }
    }
    if which("kscreen-doctor") {
        let out = std::process::Command::new("kscreen-doctor").arg("-j").envs(env.iter().map(|(k, v)| (k.as_str(), v.as_str()))).output().map_err(|e| e.to_string())?;
        let v: Value = serde_json::from_slice(&out.stdout).map_err(|e| format!("kscreen-doctor: {}", e))?;
        return Ok(kde_monitors(&v));
    }
    Err("Only GNOME and KDE desktops can list their screens".into())
}

/// Mutter's GetCurrentState: (serial, monitors, logical monitors, properties)
fn gnome_monitors(d: &Value) -> Vec<Value> {
    let physical = d[1].as_array().cloned().unwrap_or_default();
    let mut out = Vec::new();
    for lm in d[2].as_array().into_iter().flatten() {
        let (x, y, scale, primary) = (lm[0].as_i64().unwrap_or(0), lm[1].as_i64().unwrap_or(0), lm[2].as_f64().unwrap_or(1.0), lm[4].as_bool().unwrap_or(false));
        for spec in lm[5].as_array().into_iter().flatten() {
            let connector = spec[0].as_str().unwrap_or("").to_string();
            let Some(m) = physical.iter().find(|m| m[0][0].as_str() == Some(connector.as_str())) else { continue };
            let mode = m[1].as_array().into_iter().flatten().find(|md| md[6].pointer("/is-current/data") == Some(&json!(true)));
            let (w, h) = mode.map_or((0, 0), |md| (md[1].as_i64().unwrap_or(0), md[2].as_i64().unwrap_or(0)));
            let name = m[2].pointer("/display-name/data").and_then(Value::as_str).unwrap_or(&connector).to_string();
            out.push(json!({
                "id": connector, "name": name, "x": x, "y": y,
                "width": (w as f64 / scale).round() as i64, "height": (h as f64 / scale).round() as i64,
                "primary": primary, "builtin": m[2].pointer("/is-builtin/data") == Some(&json!(true))
            }));
        }
    }
    out
}

fn kde_monitors(v: &Value) -> Vec<Value> {
    v["outputs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|o| o["enabled"] == json!(true) && o["connected"] == json!(true))
        .map(|o| {
            json!({
                "id": o["name"], "name": o["name"], "x": o["pos"]["x"], "y": o["pos"]["y"],
                "width": o["size"]["width"], "height": o["size"]["height"], "primary": o["priority"] == json!(1), "builtin": false
            })
        })
        .collect()
}

fn save(st: &State) {
    let _ = std::fs::write(&st.file, json!({"monitor": st.want}).to_string());
}

/// Show the Studio on this monitor (its id), or nowhere (None)
pub fn set(monitor: Option<String>) {
    if let Some(st) = STATE.lock().unwrap().as_mut() {
        st.want = monitor;
        st.error.clear();
        save(st);
    }
    notify().notify_one();
}

pub fn view() -> Value {
    let g = STATE.lock().unwrap();
    let st = g.as_ref();
    json!({"monitor": st.and_then(|s| s.want.clone()), "error": st.map(|s| s.error.clone()).unwrap_or_default(), "available": chromium().is_some()})
}

fn set_error(e: &str) {
    if let Some(st) = STATE.lock().unwrap().as_mut() {
        if st.error != e {
            if !e.is_empty() {
                warn!("Studio on this PC's screen: {}", e);
            }
            st.error = e.to_string();
        }
    }
}

fn launch(m: &Value) -> Result<Child, String> {
    let env = session_env();
    let profile = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default().join(".cache/autoglow/studio-screen");
    no_translate_offer(&profile);
    let (x, y) = (m["x"].as_i64().unwrap_or(0), m["y"].as_i64().unwrap_or(0));
    let (w, h) = (m["width"].as_i64().unwrap_or(1920).max(640), m["height"].as_i64().unwrap_or(1080).max(360));
    let url = format!("http://127.0.0.1:{}/studio/live?pc_screen=1&lite=0", port());
    die_with_parent(
        Command::new(chromium().ok_or("No Chromium on this PC")?)
            .envs(env.iter().map(|(k, v)| (k.as_str(), v.as_str())))
            .args(["--ozone-platform=x11", "--kiosk", "--no-first-run", "--no-default-browser-check", "--noerrdialogs", "--password-store=basic"])
            .args(["--disable-features=Translate,MediaRouter", "--disable-session-crashed-bubble", "--autoplay-policy=no-user-gesture-required"])
            .arg(format!("--window-position={},{}", x, y))
            .arg(format!("--window-size={},{}", w, h))
            .arg(format!("--user-data-dir={}", profile.display()))
            .arg(url)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true),
    )
    .spawn()
    .map_err(|e| format!("Chromium not started: {}", e))
}

/// Reads the saved choice and keeps Chromium on that monitor
pub fn spawn(data_dir: PathBuf) {
    let file = data_dir.join("studio_screen.json");
    let want = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).and_then(|v| v["monitor"].as_str().map(str::to_string));
    *STATE.lock().unwrap() = Some(State { file, want, error: String::new() });
    tokio::spawn(async {
        let mut child: Option<(String, Child)> = None;
        loop {
            let want = STATE.lock().unwrap().as_ref().and_then(|s| s.want.clone());
            // Stopped, or another monitor wanted: close the window
            if let Some((on, c)) = child.as_mut() {
                let alive = matches!(c.try_wait(), Ok(None));
                if !alive || want.as_deref() != Some(on.as_str()) {
                    let _ = c.kill().await;
                    if alive {
                        info!("Studio on this PC's screen: closed on {}", on);
                    }
                    child = None;
                }
            }
            if let (Some(id), None) = (want.as_ref(), child.as_ref()) {
                match tokio::task::spawn_blocking(monitors).await.unwrap_or_else(|e| Err(e.to_string())) {
                    Ok(list) => match list.iter().find(|m| m["id"].as_str() == Some(id.as_str())) {
                        Some(m) => match launch(m) {
                            Ok(c) => {
                                info!("Studio on this PC's screen: shown on {} ({})", id, m["name"].as_str().unwrap_or(""));
                                set_error("");
                                child = Some((id.clone(), c));
                            }
                            Err(e) => set_error(&e),
                        },
                        None => set_error(&format!("{} is not connected", id)),
                    },
                    Err(e) => set_error(&e),
                }
            }
            let _ = tokio::time::timeout(CHECK_EVERY, notify().notified()).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gnome_state() {
        let d = json!([1,
            [[["DP-3", "RTK", "ANMITE", "0x1"], [["1920x1200@60", 1920, 1200, 60.0, 1.0, [1.0], {"is-current": {"type": "b", "data": true}}]], {"display-name": {"type": "s", "data": "RTK 16\""}}],
             [["HDMI-1", "SAM", "TV", "0x2"], [["3840x2160@60", 3840, 2160, 60.0, 2.0, [2.0], {"is-current": {"type": "b", "data": true}}]], {"display-name": {"type": "s", "data": "Samsung 55\""}}]],
            [[0, 0, 1.0, 0, true, [["DP-3", "RTK", "ANMITE", "0x1"]], {}], [1920, 0, 2.0, 0, false, [["HDMI-1", "SAM", "TV", "0x2"]], {}]],
            {}]);
        let m = gnome_monitors(&d);
        assert_eq!(m.len(), 2);
        assert_eq!(m[1]["id"], "HDMI-1");
        assert_eq!(m[1]["x"], 1920);
        assert_eq!(m[1]["width"], 1920);
        assert_eq!(m[1]["name"], "Samsung 55\"");
        assert_eq!(m[0]["primary"], true);
    }
}
