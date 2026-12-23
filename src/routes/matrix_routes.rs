//! /api/matrix: what the LED matrices show (web/js/features/matrix.js) and their wiring test (the setup guide)

use super::*;
use crate::led_thread::{udp_packets, wall};
use crate::matrix::canvas::{hex, Rgb};
use crate::matrix::layout::{MatrixLayout, MAX_LEDS};
use crate::matrix::picture::{Live, Mode, Moment, Picture};
use crate::matrix::runtime::{matrices, only_matrices, MatrixRuntime};
use crate::matrix::show::{key, preset, priority, Card, Page, Show, IDLE_PAGES, MOMENTS, MOTIONS, PAGES, PRESETS};
use crate::matrix::acts::ACTS;
use crate::matrix::looks::looks;
use crate::matrix::{backgrounds::BACKGROUNDS, icons::ICONS, Panel};
use base64::Engine as _;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Bytes of picture data in one answer
const MAX_RENDER: usize = 6_000_000;

fn list(items: &[(&str, &str)]) -> Value {
    items.iter().map(|(id, name)| json!({"id": id, "name": name})).collect()
}

struct Found {
    key: String,
    ip: String,
    seg: i64,
    layout: MatrixLayout,
}

fn find(s: &S, wanted: Option<&Value>) -> Result<Found, AppError> {
    let wanted = wanted.map(py_str).unwrap_or_default();
    for d in s.engine.active_devices() {
        for (seg, layout) in matrices(&d) {
            if key(&d.ip, seg) == wanted {
                return Ok(Found { key: wanted, ip: d.ip, seg, layout });
            }
        }
    }
    Err(AppError::not_found("That matrix was not found."))
}

pub async fn get(State(s): State<S>) -> ApiResult {
    let mut panels = Vec::new();
    for d in s.engine.active_devices() {
        for (seg, m) in matrices(&d) {
            let k = key(&d.ip, seg);
            let name = d.segments.iter().find(|x| x.id == seg).map(|x| x.name.clone()).unwrap_or_default();
            let color = MatrixRuntime::colors(&s.engine);
            let hexes: Vec<String> = (0..2).map(|i| color(i, &[])).map(|c| format!("#{:02x}{:02x}{:02x}", c[0] as u8, c[1] as u8, c[2] as u8)).collect();
            panels.push(json!({
                "key": k, "ip": d.ip, "segment_id": seg, "name": name, "controller": d.name, "w": m.width(), "h": m.height(),
                "alone": only_matrices(&d), "show": s.engine.matrix.shows.get(&k).as_ref(), "colors": hexes,
            }));
        }
    }
    let acts: Vec<(&str, &str)> = ACTS.iter().map(|a| (a.0, a.1)).collect();
    let all_looks: serde_json::Map<String, Value> = MOMENTS
        .iter()
        .map(|m| m.0)
        .chain(["own"])
        .map(|id| (id.to_string(), looks(id).into_iter().map(|(name, card)| json!({"name": name, "card": card})).collect()))
        .collect();
    let moments: Vec<Value> = MOMENTS.iter().map(|(id, name, group, _)| json!({"id": id, "name": name, "group": group})).collect();
    let icons: Vec<(&str, &str)> = ICONS.iter().map(|i| (i.0, i.1)).collect();
    ok(json!({
        "status": "ok", "panels": panels, "controllers": s.engine.active_devices().len(),
        "pages": list(&PAGES), "idle_pages": IDLE_PAGES, "backgrounds": list(&BACKGROUNDS), "icons": list(&icons), "acts": list(&acts), "looks": all_looks,
        "motions": list(&MOTIONS), "moments": moments, "presets": list(&PRESETS),
    }))
}

fn show_from(data: &Obj) -> Result<Show, AppError> {
    data.get("show").and_then(Show::from_value).ok_or_else(|| AppError::validation("Those matrix settings could not be read.").field("show"))
}

pub async fn save(State(s): State<S>, req: Req) -> ApiResult {
    let data = req.json()?;
    let m = find(&s, data.get("key"))?;
    let show = show_from(&data)?;
    if !s.engine.matrix.shows.save(&m.key, show.clone()) {
        return Err(AppError::persistence("The matrix settings could not be saved."));
    }
    ok(json!({"status": "ok", "show": show}))
}

pub async fn get_preset(req: Req) -> ApiResult {
    let id = req.q_or("id", "arcade");
    if !PRESETS.iter().any(|p| p.0 == id) {
        return Err(AppError::not_found("That show was not found."));
    }
    ok(json!({"status": "ok", "show": preset(&id)}))
}

/// Example words for a moment outside a game
fn example(moment: &str, score: i64) -> Vec<(&'static str, String)> {
    let (dart, total) = match moment {
        "single" => ("20", 20),
        "double" => ("D16", 32),
        "triple" => ("T20", 60),
        "bull" => ("BULL", 50),
        "miss" => ("0", 0),
        "s26" => ("1", 26),
        "s60" => ("T15", 85),
        "ton" => ("20", 121),
        "ton40" => ("20", 140),
        "s180" => ("T20", 180),
        "own" => ("20", score),
        _ => ("T19", 117),
    };
    vec![("dart", dart.into()), ("total", total.to_string())]
}

/// Part of a show as it looks with example players, and for how long it plays.
/// kind: "moment" (id), "card" (a card of its own), "turn" / "idle" (all pages), "page" (one page)
fn example_picture(show: &Show, item: &Value, colors: &dyn Fn(usize) -> Rgb, now: f64) -> Result<(Picture, f64), AppError> {
    let bad = || AppError::validation("That part of the show could not be read.");
    let mut show = show.clone();
    let kind = item["kind"].as_str().unwrap_or("");
    let mut live = Live::example(colors);
    let mut moment = None;
    let mut mode = Mode::Turn;
    let mut secs = 8.0;
    match kind {
        "moment" | "card" => {
            let id = item["id"].as_str().unwrap_or("own");
            let card = if kind == "card" { serde_json::from_value::<Card>(item["card"].clone()).map_err(|_| bad())? } else { show.moments.get(id).cloned().ok_or_else(bad)? };
            // A card out of the editor passes the same checks as a saved one
            show.moments.insert("turn".into(), card);
            show = show.cleaned();
            let card = show.moments["turn"].clone();
            if ["turn", "game_start", "bull_off"].contains(&id) {
                live.darts.clear();
                live.points = 0;
            }
            secs = card.secs;
            let color = hex(&card.color).unwrap_or_else(|| colors(0));
            // The darts such a visit has; the picture's own places are for another one
            let darts: Vec<(String, Option<(f32, f32)>)> = match id {
                "single" => vec!["20"],
                "double" => vec!["D16"],
                "triple" => vec!["T20"],
                "bull" => vec!["BULL"],
                "miss" => vec!["0"],
                "s26" => vec!["20", "5", "1"],
                "madhouse" => vec!["D1"],
                "leg_won" => vec!["D20"],
                _ => vec!["T20", "T20", "T20"],
            }
            .into_iter()
            .map(|d| (d.to_string(), None))
            .collect();
            moment = Some(Moment { darts, checkout: live.checkout.clone(), text: live.fill(&card.text, &example(id, safe_int(item.get("score"), 100))), color, start: now, priority: priority(id), card });
        }
        "page" => {
            let page = serde_json::from_value::<Page>(item["page"].clone()).map_err(|_| bad())?;
            show.turn = vec![page];
            show = show.cleaned();
            if ["score", "auto", "versus"].contains(&show.turn[0].kind.as_str()) {
                secs = 4.0;
            }
        }
        "turn" => secs = show.turn.iter().map(|p| p.secs).sum(),
        "idle" => {
            mode = Mode::Idle;
            show.idle_on = true;
            secs = show.idle.iter().map(|p| p.secs).sum();
        }
        _ => return Err(bad()),
    }
    let mut p = Picture::new(Arc::new(show), now);
    p.live = Arc::new(live);
    p.mode = mode;
    p.moments.extend(moment);
    Ok((p, secs))
}

/// Short films of parts of a show for the Matrix page, drawn exactly as the LEDs get them (at full brightness)
pub async fn render(State(s): State<S>, req: Req) -> ApiResult {
    let data = req.json()?;
    let (w, h) = (safe_int(data.get("w"), 16), safe_int(data.get("h"), 16));
    if w < 1 || h < 1 || w.saturating_mul(h) > MAX_LEDS {
        return Err(AppError::validation("That matrix size is not possible."));
    }
    let mut show = show_from(&data)?;
    show.brightness = 100;
    let items = arr(data.get("items")).to_vec();
    if items.len() > 60 {
        return Err(AppError::validation("Too many pictures at once."));
    }
    let fps = clamp(safe_int(data.get("fps"), 12), 2, 25);
    let max_secs = safe_float(data.get("secs"), 4.0).clamp(0.2, 30.0);
    let color = MatrixRuntime::colors(&s.engine);
    let films = tokio::task::spawn_blocking(move || -> Result<Vec<Value>, AppError> {
        let now = wall();
        let mut room = MAX_RENDER;
        let mut out = Vec::new();
        for item in &items {
            let (p, secs) = example_picture(&show, item, &|i| color(i, &[]), now)?;
            let frame = (w * h * 3) as usize;
            let n = ((secs.min(max_secs) * fps as f64).round() as usize).clamp(1, (room / frame).max(1));
            let mut bytes = Vec::with_capacity(n * frame);
            for i in 0..n {
                bytes.extend(p.draw(w, h, now + i as f64 / fps as f64));
            }
            room = room.saturating_sub(bytes.len());
            out.push(json!({"frames": n, "secs": secs, "data": base64::engine::general_purpose::STANDARD.encode(bytes)}));
        }
        Ok(out)
    })
    .await
    .map_err(|_| AppError::validation("The pictures could not be drawn."))??;
    ok(json!({"status": "ok", "w": w, "h": h, "fps": fps, "films": films}))
}

/// The picture a matrix shows at this moment
pub async fn live(State(s): State<S>, req: Req) -> ApiResult {
    let m = find(&s, Some(&json!(req.q_or("key", ""))))?;
    let (w, h) = (m.layout.width(), m.layout.height());
    let streaming = s.engine.get_driver(Some(&m.ip)).map_or(false, |d| d.protocol_mode() == crate::models::ProtocolMode::ActiveUdp);
    let match_on = s.engine.autodarts.as_ref().map_or(false, |a| a.active_match_id().is_some());
    let frame = s.engine.matrix.now_showing(&m.key, w, h).filter(|_| streaming);
    ok(json!({"status": "ok", "w": w, "h": h, "streaming": streaming, "match": match_on,
              "data": frame.map(|f| base64::engine::general_purpose::STANDARD.encode(f))}))
}

/// Play a part of a (maybe unsaved) show on the real matrix
pub async fn try_out(State(s): State<S>, req: Req) -> ApiResult {
    if flow_routes::match_running(&s) {
        return Err(AppError::validation("A match is running; trying it out would disturb it."));
    }
    let data = req.json()?;
    let m = find(&s, data.get("key"))?;
    let show = show_from(&data)?;
    let color = MatrixRuntime::colors(&s.engine);
    let (picture, secs) = example_picture(&show, data.get("item").unwrap_or(&Value::Null), &|i| color(i, &[]), wall())?;
    let secs = secs.clamp(1.0, 20.0);
    s.engine.matrix.try_out(&s.engine, &m.key, picture, secs).await;
    ok(json!({"status": "ok", "secs": secs, "segment_id": m.seg}))
}

static WIRING: Mutex<Option<HashMap<String, tokio::task::JoinHandle<()>>>> = Mutex::new(None);

/// End a wiring test (the guide goes on to another light test, saves or closes)
pub fn stop_wiring(ip: &str) {
    if let Some(h) = WIRING.lock().unwrap().get_or_insert_with(HashMap::new).remove(ip.trim()) {
        h.abort();
    }
}

/// A test picture for the wiring, straight to the controller: "picture" stands upright only when the layout is
/// right, "path" lights the LEDs in the order they are wired. Ends by itself after a minute and a half.
pub async fn wiring(State(s): State<S>, req: Req) -> ApiResult {
    let data = req.json()?;
    let ip = data.get("ip").map(py_str).unwrap_or_default().trim().to_string();
    if ip.is_empty() {
        return Err(AppError::validation("No IP specified").field("ip"));
    }
    stop_wiring(&ip);
    let kind = match data.get("kind").and_then(Value::as_str) {
        Some("picture") => 1,
        Some("path") => 2,
        _ => return ok(json!({"status": "ok"})),
    };
    let layout = MatrixLayout::from_value(data.get("layout")).ok_or_else(|| AppError::validation("That matrix size is not possible.").field("layout"))?;
    let start = clamp(safe_int(data.get("start"), 0), 0, 8192) as usize;
    s.engine.matrix.pause(&s.engine, &ip, 120.0).await;
    let host = ip.clone();
    let addr = tokio::net::lookup_host((host.as_str(), 21324)).await.ok().and_then(|mut a| a.next());
    let addr = addr.ok_or_else(|| AppError::unreachable(format!("Could not reach the WLED controller at {}", ip)).field("ip"))?;
    let sock = tokio::net::UdpSocket::bind("0.0.0.0:0").await.map_err(|e| AppError::validation(format!("The test picture could not be sent: {}", e)))?;
    let task = tokio::spawn(async move {
        let begin = wall();
        let mut picture = Picture::new(Arc::new(Show { brightness: 100, ..Show::default() }), begin);
        picture.wiring = kind;
        let panel = Panel { layout, picture };
        while wall() - begin < 90.0 {
            let mut buf = vec![0u8; start * 3];
            buf.extend(panel.frame(wall()));
            for p in udp_packets(&buf) {
                let _ = sock.send_to(&p, addr).await;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    });
    WIRING.lock().unwrap().get_or_insert_with(HashMap::new).insert(ip, task);
    ok(json!({"status": "ok"}))
}
