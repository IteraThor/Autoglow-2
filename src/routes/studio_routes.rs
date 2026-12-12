//! /api/studio/*: overlay settings, cameras, players with pictures, and the live scoreboard that
//! web/studio/live.html polls

use super::*;
use crate::autodarts::is_match_over;
use crate::studio::{self, PlayerError};
use crate::studio_camera::{self as cam, AcquireError, FIRST_FRAME_TIMEOUT, MAX_DELAY};
use axum::body::Body;
use axum::extract::Path;

const STALE_SNAPSHOT_SECONDS: f64 = 600.0;
const STREAM_BOUNDARY: &str = "autoglowframe";
const STREAM_FRAME_TIMEOUT: f64 = 10.0;
const CUES: [&str; 15] = [
    "idle", "intro", "live", "leg", "match", "180", "bust", "stinger", "bulloff", "layout:auto", "layout:split", "layout:board", "layout:player", "overlay:hide",
    "overlay:show",
];

fn player_err(e: PlayerError) -> AppError {
    match e {
        PlayerError::Invalid(m) => AppError::validation(m),
        PlayerError::NotFound => AppError::not_found("Player not found"),
    }
}

/// This computer's address in the local network (no packet is sent)
pub(super) fn lan_ip() -> String {
    let s = std::net::UdpSocket::bind("0.0.0.0:0").ok();
    s.and_then(|s| s.connect("192.0.2.1:80").ok().map(|_| s)).and_then(|s| s.local_addr().ok()).map(|a| a.ip().to_string()).unwrap_or_default()
}

pub async fn get_studio(State(s): State<S>, req: Req) -> ApiResult {
    let mut out = crate::obj! {"status" => "ok"};
    out.extend(s.studio.load_settings());
    // Real stats from the club games, shown by the player cards
    let sums = s.club.summaries();
    if let Some(Value::Array(ps)) = out.get_mut("players") {
        for p in ps.iter_mut() {
            if let Some(sum) = sums.get(&crate::py::py_str(&p["id"])) {
                p["club_stats"] = sum.clone();
            }
        }
    }
    let ip = lan_ip();
    let port = req.header("host").and_then(|h| h.rsplit_once(':')).and_then(|(_, p)| p.parse::<u16>().ok()).unwrap_or(80);
    out.insert("output_url".into(), json!(if ip.is_empty() { String::new() } else { format!("http://{}:{}/studio/live", ip, port) }));
    // The address for any screen: /tv picks the page or the finished video by itself (port 80: no port)
    out.insert("tv_url".into(), json!(crate::studio_network::tv_url(&ip, port)));
    let h264 = tokio::task::spawn_blocking(crate::studio_video::encoder_available).await.unwrap_or(false);
    out.insert("h264_cameras".into(), json!(h264));
    out.extend(studio::text_info());
    ok(Value::Object(out))
}

pub async fn post_studio(State(s): State<S>, req: Req) -> ApiResult {
    let data = req.json()?;
    let settings = s.studio.save_settings(&data).map_err(AppError::persistence)?;
    // The look is shared with the Overlay: the boards of a tournament this PC hosts follow at once
    if data.contains_key("theme") || data.contains_key("accent") {
        s.tournaments.overlay_changed();
    }
    let mut out = crate::obj! {"status" => "ok"};
    out.extend(settings);
    out.extend(studio::text_info());
    ok(Value::Object(out))
}

/// On a board the roster is the club PC's copy: members are edited there
/// On a board, member edits are made on the club PC; the board copies the roster back at once
async fn on_club_pc(s: &S, method: &'static str, path: String, req: &Req) -> Option<ApiResult> {
    if !s.club.is_board() {
        return None;
    }
    let ctype = req.header("content-type").unwrap_or("application/json").to_string();
    Some(s.club.forward(method, path, ctype, req.body.to_vec()).await.map(ok).map_err(AppError::validation).and_then(|r| r))
}

async fn save_player_inner(s: S, id: Option<String>, req: Req) -> ApiResult {
    let path = id.as_ref().map_or("/api/studio/players".to_string(), |i| format!("/api/studio/players/{}", i));
    if let Some(r) = on_club_pc(&s, "POST", path, &req).await {
        return r;
    }
    if !req.header("content-type").unwrap_or("").starts_with("multipart/") {
        return Err(AppError::validation("Expected a multipart form"));
    }
    let mut fields = crate::obj! {"name" => ""};
    for (k, _) in studio::PROFILE_FIELDS {
        fields.insert(k.into(), json!(""));
    }
    let mut image = None;
    for part in parse_multipart(&req) {
        if part.name == "image" && part.filename.is_some() {
            if part.data.len() > studio::MAX_IMAGE_BYTES {
                return Err(AppError::validation("Picture is larger than 5 MB"));
            }
            let d = if part.data.is_empty() { None } else { Some(part.data) };
            image = d;
        } else if fields.contains_key(&part.name) {
            let t: String = String::from_utf8_lossy(&part.data).chars().take(200).collect();
            fields.insert(part.name, json!(t));
        }
    }
    let name = py_str(&fields.shift_remove("name").unwrap_or(json!("")));
    let st = Arc::clone(&s.studio);
    let r = tokio::task::spawn_blocking(move || st.upsert_player(id.as_deref(), &name, &fields, image)).await.map_err(|_| AppError::internal("Player save failed"))?;
    let p = r.map_err(player_err)?;
    ok(json!({"status": "ok", "player": p}))
}

pub async fn save_player(State(s): State<S>, req: Req) -> ApiResult {
    save_player_inner(s, None, req).await
}

pub async fn update_player(State(s): State<S>, Path(id): Path<String>, req: Req) -> ApiResult {
    save_player_inner(s, Some(id), req).await
}

pub async fn delete_player(State(s): State<S>, Path(id): Path<String>, req: Req) -> ApiResult {
    if let Some(r) = on_club_pc(&s, "DELETE", format!("/api/studio/players/{}", id), &req).await {
        return r;
    }
    s.studio.delete_player(&id).map_err(player_err)?;
    ok(json!({"status": "ok"}))
}

pub async fn player_image(Path(name): Path<String>) -> ApiResult {
    let p = studio::image_path(&name).ok_or_else(|| AppError::not_found("Picture not found"))?;
    let b = tokio::fs::read(&p).await.map_err(|_| AppError::not_found("Picture not found"))?;
    let mut r = Response::new(Body::from(b));
    r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(studio::image_mime(&name)));
    r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=86400"));
    Ok(r)
}

/// Where the game data comes from, for the Studio page's status panel
fn source_info(s: &S) -> Value {
    let Some(ad) = &s.engine.autodarts else { return json!({"connected": false}) };
    let st = ad.lock();
    let mut o = crate::obj! {
        "connected" => st.is_connected, "match_running" => st.active_match_id().is_some(),
        "updated_ago" => if st.last_match_state_at > 0.0 { json!(studio::roundn(wall() - st.last_match_state_at, 1)) } else { Value::Null },
    };
    if let Value::Object(snap) = st.snapshot() {
        o.extend(snap);
    }
    Value::Object(o)
}

/// Play a scene on all outputs now, e.g. to try the animations without a game
pub async fn cue(State(s): State<S>, req: Req) -> ApiResult {
    let data = req.json()?;
    let scene = get_str(&data, "scene", "");
    if !CUES.contains(&scene.as_str()) {
        return Err(AppError::validation("Unknown scene"));
    }
    if let Some(rest) = scene.strip_prefix("overlay:") {
        let _ = s.studio.save_settings(&crate::obj! {"show_overlay" => rest == "show"});
    }
    let mut g = s.studio.cue.lock().unwrap();
    let id = g.as_ref().and_then(|c| c["id"].as_i64()).unwrap_or(0) + 1;
    let c = json!({"id": id, "scene": scene, "at": wall()});
    *g = Some(c.clone());
    ok(json!({"status": "ok", "cue": c}))
}

fn add_matches(players: &mut Value, settings: &Obj) {
    let list = arr(Some(players)).to_vec();
    let m = studio::map_players(&list, settings);
    if let Value::Array(ps) = players {
        for (p, mm) in ps.iter_mut().zip(m) {
            if let (Some(po), Value::Object(mo)) = (p.as_object_mut(), mm) {
                po.extend(mo);
            }
        }
    }
}

/// Scoreboard of the running (or last finished) match; ?demo=1 returns sample data
pub async fn state(State(s): State<S>, req: Req) -> ApiResult {
    let cue = s.studio.cue.lock().unwrap().clone();
    if req.q("demo") == Some("1") {
        let mut o = crate::obj! {"status" => "ok"};
        o.extend(studio::demo_scoreboard());
        o.insert("cue".into(), json!(cue));
        return ok(Value::Object(o));
    }
    let settings = s.studio.cached_settings();
    let (mut board, lobby, bull_off) = match &s.engine.autodarts {
        Some(ad) => {
            let st = ad.lock();
            let state = st.last_match_state.clone();
            let live = match &state {
                Some(stt) => st.active_match_id().is_some() || (wall() - st.last_match_state_at < STALE_SNAPSHOT_SECONDS && !is_match_over(stt)),
                None => false,
            };
            let phase = st.last_flow_state_str();
            let mut board = studio::build_scoreboard(state.as_ref(), live, &phase);
            // Best checkout per player from the darts of this match (the match card shows it)
            if st.match_darts.match_id == board.get("match_id").and_then(Value::as_str).unwrap_or_default() {
                for p in board.get_mut("players").and_then(Value::as_array_mut).into_iter().flatten() {
                    let id = p.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
                    let (finish, _) = crate::club::stats::leg_bests_from(&st.match_darts.of(&id));
                    p["best_checkout"] = json!(finish);
                }
            }
            let lobby = if live { None } else { studio::build_lobby(st.open_lobby()) };
            let bo = studio::build_bull_off(st.bull_off_view());
            (board, lobby, bo)
        }
        None => (studio::build_scoreboard(None, false, ""), None, None),
    };
    if let Some(p) = board.get_mut("players") {
        add_matches(p, &settings);
    }
    let lobby = lobby.map(|mut l| {
        if let Some(p) = l.get_mut("players") {
            add_matches(p, &settings);
        }
        Value::Object(l)
    });
    let bull_off = bull_off.map(|mut b| {
        if let Some(p) = b.get_mut("players") {
            add_matches(p, &settings);
        }
        Value::Object(b)
    });
    board.insert("lobby".into(), lobby.unwrap_or(Value::Null));
    board.insert("bull_off".into(), bull_off.unwrap_or(Value::Null));
    let src = source_info(&s);
    board.insert("source_connected".into(), src["connected"].clone());
    board.insert("source".into(), src);
    board.insert("cue".into(), json!(cue));
    let zoom = settings.get("dart_zoom").and_then(|d| d.get("enabled")) == Some(&json!(true));
    board.insert("darts".into(), json!(if zoom { s.darts.recent() } else { Vec::new() }));
    board.insert("server_time".into(), json!(studio::roundn(wall(), 3)));
    // The lobby's switch (player_camera.rs): the output leaves the player camera out while it is off
    board.insert("player_camera".into(), json!(crate::player_camera::is_on()));
    let mut o = crate::obj! {"status" => "ok"};
    o.extend(board);
    ok(Value::Object(o))
}

/// Whether the Autodarts Board Manager on this computer is running detection (and so its cameras)
pub async fn autodarts_state() -> ApiResult {
    let st = tokio::task::spawn_blocking(cam::board_manager_state).await.ok().flatten();
    let mut o = crate::obj! {"status" => "ok", "reachable" => st.is_some()};
    if let Some(Value::Object(x)) = st {
        o.extend(x);
    }
    ok(Value::Object(o))
}

/// Start Autodarts detection on this computer (the Start button of the Board Manager)
pub async fn autodarts_start(State(s): State<S>) -> ApiResult {
    let st = tokio::task::spawn_blocking(cam::start_board_manager).await.ok().flatten().ok_or_else(|| AppError::unavailable("The Autodarts Board Manager is not reachable on this computer"))?;
    if st.get("running") != Some(&json!(true)) {
        return Err(AppError::unavailable("Autodarts did not start \u{2013} check the Board Manager"));
    }
    s.cameras.retry_relays();
    let mut o = crate::obj! {"status" => "ok", "reachable" => true};
    if let Value::Object(x) = st {
        o.extend(x);
    }
    ok(Value::Object(o))
}

/// Save the Autodarts name of a match player as a Studio player's Autodarts name
pub async fn remember_name(State(s): State<S>, req: Req) -> ApiResult {
    if let Some(r) = on_club_pc(&s, "POST", "/api/studio/remember-name".into(), &req).await {
        return r;
    }
    let data = req.json()?;
    let settings = s.studio.remember_autodarts_name(&get_str(&data, "player_id", ""), &get_str(&data, "autodarts_name", "")).map_err(player_err)?;
    let mut o = crate::obj! {"status" => "ok"};
    o.extend(settings);
    ok(Value::Object(o))
}

/// The match and lobby data exactly as received from Autodarts, to check the Studio against a real game
pub async fn raw(State(s): State<S>) -> ApiResult {
    let (ms, ls) = match &s.engine.autodarts {
        Some(ad) => {
            let st = ad.lock();
            (st.last_match_state.clone(), st.last_lobby_state().cloned())
        }
        None => (None, None),
    };
    let mut r = Json(json!({"source": source_info(&s), "match_state": ms, "lobby_state": ls})).into_response();
    r.headers_mut().insert(header::CONTENT_DISPOSITION, HeaderValue::from_static("attachment; filename=\"autoglow-match-data.json\""));
    Ok(r)
}

/// Cameras the Studio can stream to every device: the Board Manager's and free USB cameras
pub async fn list_cameras() -> ApiResult {
    let (cams, used, ad) = tokio::task::spawn_blocking(|| (cam::list_cameras(), cam::board_manager_camera_locations(), cam::list_autodarts_cameras()))
        .await
        .map_err(|_| AppError::internal("Camera list failed"))?;
    let mut out = ad;
    for mut c in cams {
        let id = c["id"].as_str().unwrap_or("").to_string();
        c["source"] = json!("usb");
        c["autodarts"] = json!(used.iter().any(|loc| !loc.is_empty() && format!("-{}-", id).contains(&format!("-{}-", loc))));
        out.push(c);
    }
    ok(json!({"status": "ok", "cameras": out, "resolutions": cam::RESOLUTIONS.iter().map(|(n, _)| n).collect::<Vec<_>>(), "relay_fps": cam::RELAY_FPS}))
}

/// /dev/videoN of a USB camera on this computer; only those have picture controls here
fn usb_device(id: &str) -> Result<String, AppError> {
    if cam::autodarts_stream_url(id).is_some() {
        return Err(AppError::validation("Picture controls are only for a USB camera on the AutoGlow computer"));
    }
    cam::resolve_device(id).ok_or_else(|| AppError::not_found("Camera not found \u{2013} is it plugged in?"))
}

pub async fn get_camera_controls(req: Req) -> ApiResult {
    let dev = usb_device(req.q_or("cam", ""))?;
    let c = tokio::task::spawn_blocking(move || cam::get_controls(&dev)).await.map_err(|_| AppError::internal("failed"))?;
    let c = c.map_err(|e| AppError::unavailable(format!("Camera controls not readable: {}", e)))?;
    ok(json!({"status": "ok", "controls": c}))
}

pub async fn set_camera_controls(State(s): State<S>, req: Req) -> ApiResult {
    let data = req.json()?;
    let cam_id = get_str(&data, "cam", "");
    let slot = get_str(&data, "slot", "");
    let dev = usb_device(&cam_id)?;
    refuse_autodarts_camera(&cam_id).await?;
    let reset = get_bool(&data, "reset", false);
    let dev2 = dev.clone();
    let values: Vec<(u32, i32)> = if reset {
        let c = tokio::task::spawn_blocking(move || cam::get_controls(&dev2)).await.map_err(|_| AppError::internal("failed"))?;
        c.map_err(|e| AppError::unavailable(format!("Camera controls not writable: {}", e)))?
            .iter()
            .filter_map(|c| Some((c["id"].as_u64()? as u32, c["default"].as_i64()? as i32)))
            .collect()
    } else {
        cam::clean_control_values(data.get("values")).iter().filter_map(|(k, v)| Some((k.parse().ok()?, v.as_i64()? as i32))).collect()
    };
    let v2 = values.clone();
    let result = tokio::task::spawn_blocking(move || cam::set_controls(&dev, &v2)).await.map_err(|_| AppError::internal("failed"))?;
    let result = result.map_err(|e| AppError::unavailable(format!("Camera controls not writable: {}", e)))?;
    let saved: Obj = if reset { Obj::new() } else { values.iter().map(|(k, v)| (k.to_string(), json!(v))).collect() };
    s.studio.save_camera_controls(&slot, &cam_id, &saved, reset);
    if reset {
        // The camera's own picture: no look on top either
        s.studio.save_camera_look(&slot, &cam_id, &Value::Null);
    }
    let mut o = crate::obj! {"status" => "ok"};
    if let Value::Object(r) = result {
        o.extend(r);
    }
    ok(Value::Object(o))
}

/// Autodarts reads this camera for dart detection: its picture is set in Autodarts, not here
async fn refuse_autodarts_camera(cam_id: &str) -> Result<(), AppError> {
    let used = tokio::task::spawn_blocking(cam::board_manager_camera_locations).await.unwrap_or_default();
    if used.iter().any(|loc| !loc.is_empty() && format!("-{}-", cam_id).contains(&format!("-{}-", loc))) {
        return Err(AppError::validation("Autodarts uses this camera for dart detection; change its picture in Autodarts"));
    }
    Ok(())
}

static CALIBRATING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Automatic picture of a slot's USB camera: finds the player's face and sets exposure, white balance,
/// contrast, colour and sharpness by hand (automatics off), then saves them with the slot. Takes ~15 s.
pub async fn auto_camera_picture(State(s): State<S>, req: Req) -> ApiResult {
    use std::sync::atomic::Ordering;
    let data = req.json()?;
    let cam_id = get_str(&data, "cam", "");
    let slot = get_str(&data, "slot", "");
    let dev = usb_device(&cam_id)?;
    refuse_autodarts_camera(&cam_id).await?;
    let settings = s.studio.load_settings();
    let slot_cam = &settings["cameras"][slot.as_str()];
    if slot_cam["kind"] != json!("server") || slot_cam["device_id"] != json!(cam_id) {
        return Err(AppError::validation("Choose this camera for the slot first"));
    }
    let rotation = slot_cam["rotation"].as_u64().unwrap_or(0) as u32;
    if CALIBRATING.swap(true, Ordering::SeqCst) {
        return Err(AppError::validation("A camera picture is being set already"));
    }
    struct Busy;
    impl Drop for Busy {
        fn drop(&mut self) {
            CALIBRATING.store(false, Ordering::SeqCst);
        }
    }
    let _busy = Busy;
    let res = py_str(&settings["camera_resolution"]);
    let src = s
        .cameras
        // Nothing saved is set on open: the calibration starts from the camera's defaults itself
        .acquire(&cam_id, &res, settings["relay_fps"].as_i64().unwrap_or(15), Vec::new())
        .map_err(|_| AppError::not_found("Camera not found \u{2013} is it plugged in?"))?;
    struct Release(Arc<cam::CameraHub>, Arc<cam::FrameSource>);
    impl Drop for Release {
        fn drop(&mut self) {
            self.0.release(&self.1);
        }
    }
    let _release = Release(Arc::clone(&s.cameras), Arc::clone(&src));

    // The calibration's last frame is kept to look at afterwards (what it measured)
    let last: Arc<std::sync::Mutex<Option<Arc<Vec<u8>>>>> = Arc::default();
    let (src2, last2, handle) = (Arc::clone(&src), Arc::clone(&last), tokio::runtime::Handle::current());
    let grab = move |skip: usize| -> Result<crate::studio_autotune::Pic, String> {
        let mut seq = src2.seq();
        let mut frame = None;
        for _ in 0..=skip {
            let (s, f) = handle.block_on(src2.next_frame(seq, FIRST_FRAME_TIMEOUT)).ok_or_else(|| {
                let e = src2.error();
                if e.is_empty() { "The camera sends no picture".to_string() } else { e }
            })?;
            seq = s;
            frame = Some(f);
        }
        let frame = frame.unwrap();
        *last2.lock().unwrap() = Some(Arc::clone(&frame));
        crate::studio_autotune::decode(&frame).ok_or_else(|| "Could not read the camera picture".to_string())
    };
    #[cfg(target_os = "linux")]
    let run = move || crate::studio_autotune::calibrate(&mut crate::studio_autotune::Live::open(&dev, grab)?, rotation);
    #[cfg(not(target_os = "linux"))]
    let run = move || -> Result<crate::studio_autotune::Outcome, String> {
        let _ = (dev, grab, rotation);
        Err("The automatic picture needs a USB camera on Linux".into())
    };
    let out = tokio::task::spawn_blocking(run).await.map_err(|_| AppError::internal("failed"))?.map_err(AppError::unavailable)?;
    if let Some(f) = last.lock().unwrap().take() {
        let _ = std::fs::write(std::env::temp_dir().join(format!("autoglow-camera-auto-{}.jpg", slot)), &*f);
    }
    let saved: Obj = out.values.iter().map(|(k, v)| (k.to_string(), json!(v))).collect();
    s.studio.save_camera_controls(&slot, &cam_id, &saved, true);
    let look = out.look.json();
    s.studio.save_camera_look(&slot, &cam_id, &look);
    info!("Studio {} camera picture set automatically: {} (face {})", slot, out.summary, if out.face.is_some() { "found" } else { "not found" });
    ok(json!({"status": "ok", "controls": saved, "look": look, "face": out.face, "summary": out.summary, "notes": out.notes}))
}

/// The Studio output's player camera while the lobby's switch is off (cameras.js knows this text)
const PLAYER_CAMERA_OFF: &str = "Player camera is off";

fn parse_delay(req: &Req) -> f64 {
    req.q("delay").and_then(|d| d.parse::<f64>().ok()).filter(|d| d.is_finite()).map(|d| d.max(0.0).min(MAX_DELAY)).unwrap_or(0.0)
}

fn mjpeg_part(frame: &[u8]) -> bytes::Bytes {
    // X-Sent: when the frame left AutoGlow (Unix ms), for the live page's lag readout
    let mut b = format!("--{}\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\nX-Sent: {}\r\n\r\n", STREAM_BOUNDARY, frame.len(), crate::studio_video::unix_ms()).into_bytes();
    b.extend_from_slice(frame);
    b.extend_from_slice(b"\r\n");
    bytes::Bytes::from(b)
}

/// MJPEG stream of a camera (?cam=<id>&res=720p[&delay=s]); any browser shows it as an <img>
pub async fn camera_stream(State(s): State<S>, req: Req) -> ApiResult {
    let settings = s.studio.load_settings();
    let res = req.q("res").filter(|r| !r.is_empty()).map(str::to_string).unwrap_or_else(|| py_str(&settings["camera_resolution"]));
    let cam_id = req.q_or("cam", "").to_string();
    let fps = settings["relay_fps"].as_i64().unwrap_or(15);
    let gated = crate::player_camera::gated(&cam_id, req.q("preview") == Some("1"));
    if gated && !crate::player_camera::is_on() {
        return Err(AppError::unavailable(PLAYER_CAMERA_OFF));
    }
    let src = match s.cameras.acquire(&cam_id, &res, fps, s.studio.saved_controls(&cam_id)) {
        Ok(src) => src,
        Err(AcquireError::NotFound) => return Err(AppError::not_found("Camera not found")),
    };
    let delay = parse_delay(&req);
    if delay > 0.0 {
        src.keep_history(delay);
    }
    let start = if src.has_frame() { src.seq().saturating_sub(1) } else { 0 };
    let mut first = src.next_frame(start, FIRST_FRAME_TIMEOUT).await;
    if first.is_some() && delay > 0.0 {
        first = src.delayed_frame(0, delay, delay + FIRST_FRAME_TIMEOUT).await;
    }
    let Some((seq, frame)) = first else {
        let e = src.error();
        s.cameras.release(&src);
        return Ok(json_status(503, json!({"status": "error", "message": if e.is_empty() { "The camera sends no picture".to_string() } else { e }})));
    };
    struct Guard(Arc<cam::CameraHub>, Arc<cam::FrameSource>);
    impl Drop for Guard {
        fn drop(&mut self) {
            self.0.release(&self.1);
        }
    }
    let guard = Guard(Arc::clone(&s.cameras), Arc::clone(&src));
    let stream = futures_util::stream::unfold((Some((seq, frame)), guard, delay), move |(next, g, delay)| async move {
        let (seq, frame) = next?;
        // The lobby's player camera switch went off (player_camera.rs): end the stream
        if gated && !crate::player_camera::is_on() {
            return None;
        }
        let part = mjpeg_part(&frame);
        // A slow viewer simply gets fewer frames: always the newest one, never a backlog
        let after = if delay > 0.0 { g.1.delayed_frame(seq, delay, STREAM_FRAME_TIMEOUT).await } else { g.1.next_frame(g.1.seq(), STREAM_FRAME_TIMEOUT).await };
        Some((Ok::<_, std::io::Error>(part), (after, g, delay)))
    });
    let mut r = Response::new(Body::from_stream(stream));
    r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_str(&format!("multipart/x-mixed-replace; boundary={}", STREAM_BOUNDARY)).unwrap());
    r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache, no-store, must-revalidate"));
    r.headers_mut().insert(header::PRAGMA, HeaderValue::from_static("no-cache"));
    Ok(r)
}

/// One picture of a camera (?cam=<id>&res=720p&after=<seq>[&delay=s]): the newest one after `after`, as
/// soon as there is one. A screen asks for the next when it is ready for it, so a slow TV or network gets
/// fewer pictures but never old ones; a running stream (above) fills the network buffers and lags seconds.
pub async fn camera_frame(State(s): State<S>, req: Req) -> ApiResult {
    let settings = s.studio.cached_settings();
    let cam_id = req.q_or("cam", "").to_string();
    let res = req.q("res").filter(|r| !r.is_empty()).map(str::to_string).unwrap_or_else(|| py_str(&settings["camera_resolution"]));
    if crate::player_camera::gated(&cam_id, req.q("preview") == Some("1")) && !crate::player_camera::is_on() {
        return Err(AppError::unavailable(PLAYER_CAMERA_OFF));
    }
    let src = s
        .cameras
        .acquire(&cam_id, &res, settings["relay_fps"].as_i64().unwrap_or(15), s.studio.saved_controls(&cam_id))
        .map_err(|_| AppError::not_found("Camera not found"))?;
    struct Guard(Arc<cam::CameraHub>, Arc<cam::FrameSource>);
    impl Drop for Guard {
        fn drop(&mut self) {
            self.0.release(&self.1);
        }
    }
    let _guard = Guard(Arc::clone(&s.cameras), Arc::clone(&src));
    // A number from before the camera was opened again counts from the start
    let after = req.q("after").and_then(|a| a.parse::<u64>().ok()).filter(|a| *a <= src.seq()).unwrap_or(0);
    let delay = parse_delay(&req);
    let frame = if delay > 0.0 {
        src.keep_history(delay);
        src.delayed_frame(after, delay, delay + FIRST_FRAME_TIMEOUT).await
    } else {
        src.next_frame(after, FIRST_FRAME_TIMEOUT).await
    };
    let Some((seq, frame)) = frame else {
        let e = src.error();
        return Err(AppError::unavailable(if e.is_empty() { "The camera sends no picture".to_string() } else { e }));
    };
    let mut r = Response::new(Body::from((*frame).clone()));
    let h = r.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/jpeg"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert("x-seq", HeaderValue::from(seq));
    h.insert("x-sent", HeaderValue::from(crate::studio_video::unix_ms()));
    Ok(r)
}

/// This computer's clock (Unix ms): the live page's lag readout lines its own clock up with it
pub async fn clock() -> ApiResult {
    ok(json!({"now": crate::studio_video::unix_ms()}))
}

/// A Studio output reports a camera problem (TVs have no developer tools): written to the log
pub async fn output_log(req: Req) -> ApiResult {
    let data = req.json()?;
    let c: String = get_str(&data, "camera", "").chars().take(40).collect();
    let m: String = get_str(&data, "message", "").chars().take(200).collect();
    let st: String = get_str(&data, "status", "").chars().take(12).collect();
    let agent: String = req.header("user-agent").unwrap_or("").chars().take(120).collect();
    warn!(
        "Studio output {}: {} \u{2013} {} (status {}, secure={}, webcodecs={}) [{}]",
        req.client_ip(),
        c,
        if m.is_empty() { "no picture".into() } else { m },
        st,
        data.get("secure").map(py_str).unwrap_or_else(|| "None".into()),
        data.get("webcodecs").map(py_str).unwrap_or_else(|| "None".into()),
        agent
    );
    ok(json!({"status": "ok"}))
}

/// A camera as H.264 in fragmented MP4 (?cam=<id>&res=720p&delay=<s>); the codec string is in X-Codec
pub async fn camera_video(State(s): State<S>, req: Req) -> ApiResult {
    if !tokio::task::spawn_blocking(crate::studio_video::encoder_available).await.unwrap_or(false) {
        return Err(AppError::unavailable("No H.264 encoder (ffmpeg with VAAPI) on this computer"));
    }
    let settings = s.studio.load_settings();
    let cam_id = req.q_or("cam", "").to_string();
    let res = req.q("res").filter(|r| !r.is_empty()).map(str::to_string).unwrap_or_else(|| py_str(&settings["camera_resolution"]));
    let delay = parse_delay(&req);
    let gated = crate::player_camera::gated(&cam_id, req.q("preview") == Some("1"));
    if gated && !crate::player_camera::is_on() {
        return Err(AppError::unavailable(PLAYER_CAMERA_OFF));
    }
    let c = s.video.get(&cam_id, &res, settings["relay_fps"].as_i64().unwrap_or(15), s.studio.saved_controls(&cam_id), delay, None);
    let viewer = c.add_viewer();
    if !c.wait_ready(FIRST_FRAME_TIMEOUT + delay + 5.0).await {
        let (_, _, e) = c.init_codec();
        s.video.release(&c, &viewer);
        return Ok(json_status(503, json!({"status": "error", "message": if e.is_empty() { "The camera sends no picture".to_string() } else { e }})));
    }
    let (init, codec, _) = c.init_codec();
    struct Guard(Arc<crate::studio_video::VideoHub>, Arc<crate::studio_video::H264Camera>, Option<crate::studio_video::ViewerHandle>);
    impl Drop for Guard {
        fn drop(&mut self) {
            if let Some(v) = &self.2 {
                self.0.release(&self.1, v);
            }
        }
    }
    let g = Guard(Arc::clone(&s.video), Arc::clone(&c), Some(viewer));
    let first = bytes::Bytes::from(init.map(|i| (*i).clone()).unwrap_or_default());
    let stream = futures_util::stream::unfold((Some(first), g), move |(first, mut g)| async move {
        if let Some(f) = first {
            return Some((Ok::<_, std::io::Error>(f), (None, g)));
        }
        if gated && !crate::player_camera::is_on() {
            return None;
        }
        let rx = &mut g.2.as_mut()?.rx;
        let frag = rx.recv().await.flatten()?;
        let mut out = (*frag).clone();
        // How many fragments still wait for this viewer: a backlog means the network is too slow
        if out.len() >= crate::studio_video::STAMP_SIZE && &out[4..8] == b"agts" {
            out[20..24].copy_from_slice(&(rx.len() as u32).to_be_bytes());
        }
        Some((Ok(bytes::Bytes::from(out)), (None, g)))
    });
    let mut r = Response::new(Body::from_stream(stream));
    r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("video/mp4"));
    r.headers_mut().insert("x-codec", HeaderValue::from_str(&codec).unwrap_or(HeaderValue::from_static("avc1.640028")));
    r.headers_mut().insert("access-control-expose-headers", HeaderValue::from_static("X-Codec"));
    r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache, no-store, must-revalidate"));
    Ok(r)
}

/// A camera over WebRTC (src/studio_webrtc.rs) for outputs without WebCodecs (TVs and phones on
/// http://<LAN address>): the body is the browser's SDP offer, the answer comes back as text with the
/// session in X-Session. ?h=<lines>: how many picture lines the camera needs on that screen.
pub async fn camera_webrtc(State(s): State<S>, req: Req) -> ApiResult {
    use crate::studio_webrtc as rtc;
    if !tokio::task::spawn_blocking(crate::studio_video::encoder_available).await.unwrap_or(false) {
        return Err(AppError::unavailable("No H.264 encoder (ffmpeg with VAAPI) on this computer"));
    }
    let offer = String::from_utf8_lossy(&req.body).into_owned();
    if !offer.starts_with("v=0") {
        return Err(AppError::validation("The body must be an SDP offer"));
    }
    let settings = s.studio.load_settings();
    // ?render=1: the whole Studio as one video, drawn by this PC (studio_render.rs, /studio/tv)
    let render = req.q("render") == Some("1");
    if render && !tokio::task::spawn_blocking(crate::studio_render::available).await.unwrap_or(false) {
        return Err(AppError::unavailable("This PC cannot draw the Studio as video (needs weston, Chromium and GStreamer with VA)"));
    }
    let cam_id = if render { "render".to_string() } else { req.q_or("cam", "").to_string() };
    let res = req.q("res").filter(|r| !r.is_empty()).map(str::to_string).unwrap_or_else(|| py_str(&settings["camera_resolution"]));
    let delay = if render { 0.0 } else { parse_delay(&req) };
    let want = req.q("h").and_then(|v| v.parse::<u32>().ok()).unwrap_or(1080);
    let gated = !render && crate::player_camera::gated(&cam_id, req.q("preview") == Some("1"));
    if gated && !crate::player_camera::is_on() {
        return Err(AppError::unavailable(PLAYER_CAMERA_OFF));
    }
    let source = rtc::Source {
        video: Arc::clone(&s.video),
        controls: s.studio.saved_controls(&cam_id),
        cam_id,
        res,
        fps: settings["relay_fps"].as_i64().unwrap_or(15),
        delay,
        render,
    };
    let step = if render { rtc::first_step(want).max(crate::studio_guard::min_step()) } else { rtc::first_step(want) };
    let c = source.open(step);
    let viewer = c.add_viewer();
    // The hidden desktop needs a few seconds to start Chromium and draw the page
    let wait = if render { 30.0 } else { FIRST_FRAME_TIMEOUT + delay + 5.0 };
    if !c.wait_ready(wait).await {
        let (_, _, e) = c.init_codec();
        s.video.release(&c, &viewer);
        return Ok(json_status(503, json!({"status": "error", "message": if e.is_empty() { "The camera sends no picture".to_string() } else { e }})));
    }
    let first = rtc::Sub::new(c, viewer, step);
    match rtc::answer(source, first, want, &offer, gated, req.client_ip()).await {
        Ok((sdp, id)) => {
            let mut r = Response::new(Body::from(sdp));
            r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/sdp"));
            r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            r.headers_mut().insert("x-session", HeaderValue::from_str(&id.to_string()).unwrap_or(HeaderValue::from_static("0")));
            r.headers_mut().insert("access-control-expose-headers", HeaderValue::from_static("X-Session"));
            Ok(r)
        }
        Err(e) => Ok(json_status(500, json!({"status": "error", "message": e}))),
    }
}

// --- The finished video for screens without WebRTC (src/studio_tv_out.rs) -------------------------------
async fn video_possible() -> bool {
    tokio::task::spawn_blocking(crate::studio_render::available).await.unwrap_or(false)
}

/// What the start page /tv needs to know: whether this PC can send the finished video
pub async fn tv_info() -> ApiResult {
    ok(json!({"status": "ok", "video": video_possible().await}))
}

/// HLS of the finished video: /api/studio/hls/<height>/ts.m3u8 (MPEG-TS) or mp4.m3u8 (fMP4) and their files
pub async fn tv_hls(State(s): State<S>, Path((height, file)): Path<(u32, String)>) -> ApiResult {
    let step = crate::studio_tv_out::step_of(height).ok_or_else(|| AppError::not_found("No such picture height"))?;
    if !video_possible().await {
        return Err(AppError::unavailable("This PC cannot draw the Studio as video"));
    }
    let out = crate::studio_tv_out::get(&s.video, crate::studio_tv_out::Kind::Hls, step);
    let Some(bytes) = out.hls_file(&file).await else {
        let e = out.error();
        return Err(if file.ends_with(".m3u8") { AppError::unavailable(if e.is_empty() { "The video did not start".to_string() } else { e }) } else { AppError::not_found("No such segment") });
    };
    let kind = match file.rsplit('.').next() {
        Some("m3u8") => "application/vnd.apple.mpegurl",
        Some("ts") => "video/mp2t",
        _ => "video/mp4",
    };
    let mut r = Response::new(Body::from(bytes));
    r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(kind));
    r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static(if file.ends_with(".m3u8") { "no-store" } else { "max-age=60" }));
    Ok(r)
}

/// The finished video as still pictures, for browsers without video players that could play it: the
/// next JPEG after the request came in (a page asks again as soon as one arrived)
pub async fn tv_picture(State(s): State<S>) -> ApiResult {
    if !video_possible().await {
        return Err(AppError::unavailable("This PC cannot draw the Studio as video"));
    }
    let out = crate::studio_tv_out::still(&s.video);
    let Some(jpeg) = out.next_picture().await else {
        let e = out.error();
        return Err(AppError::unavailable(if e.is_empty() { "The video did not start".to_string() } else { e }));
    };
    let mut r = Response::new(Body::from((*jpeg).clone()));
    r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("image/jpeg"));
    r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(r)
}

/// The camera of a WebRTC session is now shown this many picture lines high (?session=<id>&h=<lines>)
pub async fn camera_webrtc_view(req: Req) -> ApiResult {
    let id = req.q("session").and_then(|v| v.parse::<u64>().ok()).ok_or_else(|| AppError::validation("session missing"))?;
    let lines = req.q("h").and_then(|v| v.parse::<u32>().ok()).ok_or_else(|| AppError::validation("h missing"))?;
    if !crate::studio_webrtc::set_want(id, lines) {
        return Err(AppError::not_found("No such WebRTC session"));
    }
    ok(json!({"status": "ok"}))
}

// --- What the outputs get: their own measurements (POST /api/studio/output-stats, every few seconds)
// and the WebRTC sessions as AutoGlow sees them; GET /api/studio/outputs ---------------------------------
const OUTPUT_STATS_KEEP: f64 = 60.0;
const OUTPUT_STATS_LOG_EVERY: f64 = 60.0;
/// (page id, last report, last logged, report)
static OUTPUT_STATS: std::sync::Mutex<Vec<(String, f64, f64, Value)>> = std::sync::Mutex::new(Vec::new());
/// Screens told to switch mode (Studio › Screens): (device or page id, mode, when). The screen picks it up
/// with its next report and opens /tv?mode=<mode>
static SWITCH: std::sync::Mutex<Vec<(String, String, f64)>> = std::sync::Mutex::new(Vec::new());
const SWITCH_KEEP: f64 = 60.0;
const MODES: [&str; 4] = ["auto", "page", "lite", "video"];

pub async fn output_stats(req: Req) -> ApiResult {
    let data = req.json()?;
    let page: String = get_str(&data, "page", "").chars().take(40).collect();
    if page.is_empty() {
        return Err(AppError::validation("page missing"));
    }
    let agent: String = req.header("user-agent").unwrap_or("").chars().take(160).collect();
    let mut entry = json!({"client": req.client_ip(), "agent": agent});
    for k in ["cameras", "scene", "layout", "screen", "lite", "device", "mode", "via", "auto", "page_fps", "render", "pc_screen"] {
        if let Some(v) = data.get(k) {
            entry[k] = v.clone();
        }
    }
    let now = wall();
    let mut list = OUTPUT_STATS.lock().unwrap();
    list.retain(|(_, at, _, _)| now - at < OUTPUT_STATS_KEEP);
    let logged = list.iter().find(|(p, ..)| *p == page).map_or(0.0, |(_, _, l, _)| *l);
    // One line a minute per output in the log: a TV has no developer tools
    let log_now = now - logged >= OUTPUT_STATS_LOG_EVERY;
    if log_now {
        // Only what this output measures (still pictures have no bitrate or loss)
        let line = |c: &Value| {
            [("name", "", ""), ("kind", "", ""), ("size", "", ""), ("fps", "", "fps"), ("kbps", "", "kbit/s"), ("loss", "loss ", "%"), ("freezes", "freezes ", "")]
                .iter()
                .filter_map(|(k, before, after)| c.get(*k).filter(|v| !v.is_null()).map(|v| format!("{}{}{}", before, py_str(v), after)))
                .collect::<Vec<_>>()
                .join(" ")
        };
        let cams: Vec<String> = entry["cameras"].as_array().map(|a| a.iter().map(line).collect()).unwrap_or_default();
        info!("Studio output {}: {} [{}]", req.client_ip(), if cams.is_empty() { "no camera".to_string() } else { cams.join("; ") }, agent);
    }
    let device = entry.get("device").map(py_str).filter(|d| !d.is_empty()).unwrap_or_else(|| page.clone());
    list.retain(|(p, ..)| *p != page);
    list.push((page.clone(), now, if log_now { now } else { logged }, entry));
    drop(list);
    // A switch asked for in Studio › Screens: this screen opens /tv in that mode
    let mut switch = SWITCH.lock().unwrap();
    switch.retain(|(_, _, at)| now - at < SWITCH_KEEP);
    if let Some(i) = switch.iter().position(|(id, ..)| *id == device || *id == page) {
        let (_, mode, _) = switch.remove(i);
        info!("Studio output {}: switched to {}", req.client_ip(), mode);
        return ok(json!({"status": "ok", "go": format!("/tv?mode={}", mode)}));
    }
    ok(json!({"status": "ok"}))
}

/// Studio › Screens: switch one screen (its device id, else its page id) to auto, page, lite or video
pub async fn output_switch(req: Req) -> ApiResult {
    let data = req.json()?;
    let id: String = get_str(&data, "device", "").chars().take(40).collect();
    let mode = get_str(&data, "mode", "");
    if id.is_empty() || !MODES.contains(&mode.as_str()) {
        return Err(AppError::validation("device and mode (auto, page, lite or video) needed"));
    }
    let mut switch = SWITCH.lock().unwrap();
    switch.retain(|(d, ..)| *d != id);
    switch.push((id, mode, wall()));
    ok(json!({"status": "ok"}))
}

pub async fn outputs() -> ApiResult {
    let now = wall();
    let list: Vec<Value> = OUTPUT_STATS
        .lock()
        .unwrap()
        .iter()
        .filter(|(_, at, _, _)| now - at < OUTPUT_STATS_KEEP)
        .map(|(page, at, _, e)| {
            let mut e = e.clone();
            e["page"] = json!(page);
            e["seconds_ago"] = json!((now - at).round());
            e
        })
        .collect();
    let switching: Vec<Value> = SWITCH.lock().unwrap().iter().filter(|(_, _, at)| now - at < SWITCH_KEEP).map(|(d, m, _)| json!({"device": d, "mode": m})).collect();
    ok(json!({"outputs": list, "switching": switching, "webrtc": crate::studio_webrtc::sessions_json()}))
}

/// The look of the Studio, the Dashboard and the Overlay, and whether it is the same on all three
/// (src/look.rs)
pub async fn get_look() -> ApiResult {
    ok(crate::look::view())
}

pub async fn post_look(State(s): State<S>, req: Req) -> ApiResult {
    let out = crate::look::set(&s.studio, &s.dashboard, &req.json()?).map_err(AppError::validation)?;
    // The boards of a tournament this PC hosts follow at once
    s.tournaments.overlay_changed();
    ok(out)
}

// --- Studio › Screens: the address as a QR code, this PC's network and load, Play on TV (DLNA), the Studio
// on this PC's own screen ---------------------------------------------------------------------------------

/// The TV address and its QR code (for phones and tablets)
pub async fn tv_qr(State(s): State<S>) -> ApiResult {
    let url = crate::studio_network::tv_url(&lan_ip(), s.tournaments.port());
    if url.is_empty() {
        return Err(AppError::unavailable("This PC has no network address"));
    }
    // Capitals, digits and ":/." fit the QR's denser alphanumeric mode: fewer, bigger squares (/TV is
    // served like /tv)
    let code = url.to_uppercase();
    let svg = qrcode::QrCode::new(code.as_bytes())
        .map_err(|_| AppError::internal("Could not make the QR code"))?
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(200, 200)
        .quiet_zone(true)
        .dark_color(qrcode::render::svg::Color("#000000"))
        .light_color(qrcode::render::svg::Color("#ffffff"))
        .build();
    ok(json!({"status": "ok", "url": url, "svg": svg}))
}

/// This PC: its network as the TVs see it, and the dart-detection guard of the drawn video
pub async fn pc_status() -> ApiResult {
    let ip = lan_ip();
    let net = tokio::task::spawn_blocking(move || crate::studio_network::check(&ip)).await.unwrap_or(Value::Null);
    ok(json!({"status": "ok", "network": net, "guard": crate::studio_guard::view(), "video": video_possible().await}))
}

/// The guard's level alone (the drawn page polls it to switch light mode)
pub async fn guard_level() -> ApiResult {
    ok(json!({"level": crate::studio_guard::level()}))
}

/// WiFi power saving off ({"reconnect": true}: reconnect now so it applies at once)
pub async fn power_save_off(req: Req) -> ApiResult {
    let reconnect = req.json().map(|d| d.get("reconnect") == Some(&json!(true))).unwrap_or(false);
    let ip = lan_ip();
    tokio::task::spawn_blocking(move || crate::studio_network::power_save_off(&ip, reconnect)).await.map_err(|e| AppError::internal(e.to_string()))?.map(ok).map_err(AppError::validation)?
}

/// The drawn video as one endless MPEG-TS stream (?h=720 for a smaller step), for TV media players and VLC
pub async fn tv_ts(State(s): State<S>, req: Req) -> ApiResult {
    if !video_possible().await {
        return Err(AppError::unavailable("This PC cannot draw the Studio as video"));
    }
    let height = req.q("h").and_then(|v| v.parse::<u32>().ok()).unwrap_or(1080);
    let step = crate::studio_tv_out::step_of(height).ok_or_else(|| AppError::validation("h: 360, 540, 720 or 1080"))?;
    let stream = crate::studio_tv_out::ts_stream(&s.video, step).await.map_err(AppError::unavailable)?;
    let mut r = Response::new(Body::from_stream(stream));
    let h = r.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("video/mp2t"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    // What TV media players (DLNA) look for in a live stream
    h.insert("transferMode.dlna.org", HeaderValue::from_static("Streaming"));
    h.insert("contentFeatures.dlna.org", HeaderValue::from_static("DLNA.ORG_OP=00;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000"));
    Ok(r)
}

/// TVs with a media player on the network (searches about 3 s)
pub async fn dlna_list() -> ApiResult {
    let ip = lan_ip();
    let list = tokio::task::spawn_blocking(move || crate::studio_dlna::search(&ip)).await.map_err(|e| AppError::internal(e.to_string()))?.map_err(AppError::unavailable)?;
    ok(json!({"status": "ok", "tvs": list}))
}

/// {"id": <from the list>, "play": true|false}
pub async fn dlna_control(State(s): State<S>, req: Req) -> ApiResult {
    let data = req.json()?;
    let id = get_str(&data, "id", "");
    let play = data.get("play") != Some(&json!(false));
    if play && !video_possible().await {
        return Err(AppError::unavailable("This PC cannot draw the Studio as video"));
    }
    let url = format!("http://{}:{}/api/studio/tv.ts", lan_ip(), s.tournaments.port());
    tokio::task::spawn_blocking(move || if play { crate::studio_dlna::play(&id, &url) } else { crate::studio_dlna::stop(&id) })
        .await
        .map_err(|e| AppError::internal(e.to_string()))?
        .map_err(AppError::validation)?;
    ok(json!({"status": "ok"}))
}

/// This PC's screens and which one shows the Studio
pub async fn pc_screens() -> ApiResult {
    let list = tokio::task::spawn_blocking(crate::studio_pc_screen::monitors).await.map_err(|e| AppError::internal(e.to_string()))?;
    let mut out = crate::studio_pc_screen::view();
    match list {
        Ok(l) => out["monitors"] = json!(l),
        Err(e) => {
            out["monitors"] = json!([]);
            out["why"] = json!(e);
        }
    }
    ok(out)
}

/// {"monitor": "<id>"} shows the Studio there, {"monitor": null} closes it
pub async fn set_pc_screen(req: Req) -> ApiResult {
    let data = req.json()?;
    let monitor = data.get("monitor").and_then(Value::as_str).filter(|m| !m.is_empty()).map(|m| m.chars().take(40).collect::<String>());
    crate::studio_pc_screen::set(monitor);
    ok(crate::studio_pc_screen::view())
}
