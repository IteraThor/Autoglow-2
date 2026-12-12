//! Dart detection comes first: while this PC draws the Studio video (studio_render.rs), Autodarts must keep
//! its frame rate. Every 2 s this compares Autodarts' processing rate (GET :3180/api/system, stats.fps)
//! with its target (config.cam.fps) and looks at the CPU. When detection falls behind, the video eases off
//! one level; when all is calm for a minute, it comes back one level.
//!   level 0  as set
//!   level 1  the drawn page in light mode (no WebGL, calmer animations), at most 720p
//!   level 2  light mode, at most 540p
//! Studio › Screens shows the level and why (GET /api/studio/pc).

use crate::studio_camera::BOARD_MANAGER_URL;
use log::info;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Duration;

const EVERY: Duration = Duration::from_secs(2);
/// Detection below this share of its target counts as falling behind
const SLOW_AT: f64 = 0.85;
/// ... and back to normal from this share on
const CALM_AT: f64 = 0.95;
/// The whole CPU this busy while Autodarts runs counts as falling behind too
const BUSY_AT: f64 = 92.0;
const CALM_BUSY: f64 = 75.0;
/// Samples (EVERY apart) before a level changes
const DOWN_AFTER: u32 = 5;
const UP_AFTER: u32 = 30;
pub const MAX_LEVEL: usize = 2;

static LEVEL: AtomicUsize = AtomicUsize::new(0);
static NOW: Mutex<Option<Value>> = Mutex::new(None);

pub fn level() -> usize {
    LEVEL.load(Ordering::Relaxed)
}

/// The lowest ladder step (highest index) the drawn video may use now
pub fn min_step() -> usize {
    match level() {
        0 => 0,
        1 => 1,
        _ => 2,
    }
}

/// What the guard sees now (Studio › Screens)
pub fn view() -> Value {
    let mut v = NOW.lock().unwrap().clone().unwrap_or_else(|| json!({}));
    v["level"] = json!(level());
    v["drawing"] = json!(crate::studio_render::drawing());
    v
}

/// (busy, total) jiffies of all CPUs together
fn cpu_jiffies() -> Option<(u64, u64)> {
    let stat = std::fs::read_to_string("/proc/stat").ok()?;
    let line = stat.lines().next()?.strip_prefix("cpu ")?;
    let n: Vec<u64> = line.split_whitespace().filter_map(|x| x.parse().ok()).collect();
    if n.len() < 5 {
        return None;
    }
    let total: u64 = n.iter().take(8).sum();
    let idle = n[3] + n[4];
    Some((total - idle, total))
}

/// Autodarts now: (running, processed fps, target fps)
fn autodarts() -> Option<(bool, f64, f64)> {
    let s = crate::http::get_json(&format!("{}/api/system", BOARD_MANAGER_URL), 1.5).ok()?;
    let running = s.pointer("/camState/isRunning").and_then(Value::as_bool).unwrap_or(false);
    let fps = s.pointer("/stats/fps").and_then(Value::as_f64).unwrap_or(0.0);
    let target = s.pointer("/config/cam/fps").and_then(Value::as_f64).unwrap_or(0.0);
    Some((running, fps, target))
}

pub fn spawn() {
    tokio::spawn(async {
        let mut last = cpu_jiffies();
        let (mut slow, mut calm) = (0u32, 0u32);
        let mut tick = tokio::time::interval(EVERY);
        loop {
            tick.tick().await;
            let now = cpu_jiffies();
            let cpu = match (last, now) {
                (Some((b0, t0)), Some((b1, t1))) if t1 > t0 => Some((b1 - b0) as f64 * 100.0 / (t1 - t0) as f64),
                _ => None,
            };
            last = now;
            if !crate::studio_render::drawing() {
                // Nothing drawn: nothing to protect from, the next video starts as set
                if level() > 0 {
                    LEVEL.store(0, Ordering::Relaxed);
                }
                *NOW.lock().unwrap() = Some(json!({"cpu": cpu.map(|c| c.round())}));
                slow = 0;
                calm = 0;
                continue;
            }
            let ad = tokio::task::spawn_blocking(autodarts).await.ok().flatten();
            let (running, fps, target) = ad.unwrap_or((false, 0.0, 0.0));
            let busy = cpu.unwrap_or(0.0);
            let behind = running && ((target > 0.0 && fps < target * SLOW_AT) || busy >= BUSY_AT);
            let fine = !running || (fps >= target * CALM_AT && busy < CALM_BUSY);
            slow = if behind { slow + 1 } else { 0 };
            calm = if fine { calm + 1 } else { 0 };
            let lvl = level();
            let why = if target > 0.0 && fps < target * SLOW_AT { "detection" } else { "cpu" };
            if slow >= DOWN_AFTER && lvl < MAX_LEVEL {
                LEVEL.store(lvl + 1, Ordering::Relaxed);
                info!("Studio video eases off (level {}): Autodarts {:.0}/{:.0} fps, CPU {:.0}%", lvl + 1, fps, target, busy);
                slow = 0;
            } else if calm >= UP_AFTER && lvl > 0 {
                LEVEL.store(lvl - 1, Ordering::Relaxed);
                info!("Studio video back up (level {}): Autodarts {:.0}/{:.0} fps, CPU {:.0}%", lvl - 1, fps, target, busy);
                calm = 0;
            }
            *NOW.lock().unwrap() = Some(json!({
                "cpu": busy.round(),
                "autodarts": ad.map(|_| json!({"running": running, "fps": (fps * 10.0).round() / 10.0, "target": target})),
                "reason": if level() > 0 { json!(why) } else { Value::Null },
            }));
        }
    });
}
