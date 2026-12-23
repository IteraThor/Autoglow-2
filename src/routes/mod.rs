//! The route table: every SPA page, REST endpoint and WebSocket

use crate::errors::{json_status, ok, ApiResult, AppError};
use crate::http;
use crate::led_thread::wall;
use crate::py::*;
use crate::server::{no_store_file, Req, S};
use crate::wled::{self, WledDriver};
use axum::extract::State;
use axum::http::{header, HeaderValue};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use log::{error, info, warn};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;

mod auth;
mod autodarts_routes;
mod config;
mod dashboard_routes;
mod flow_routes;
mod hub;
mod misc_routes;
mod matrix_routes;
mod overlay_routes;
mod power;
mod preset_routes;
mod studio_routes;
mod club_routes;
mod club_screen_routes;
mod join_routes;
mod tournament_routes;
mod wled_routes;

/// Save the current config to disk
pub fn save_cfg(s: &S, cfg: &mut crate::models::AppConfig) -> bool {
    crate::storage::save_app_config(cfg, &s.engine.config_path)
}

pub struct Part {
    pub name: String,
    pub filename: Option<String>,
    pub data: Vec<u8>,
}

/// The parts of a multipart/form-data body
pub fn parse_multipart(req: &Req) -> Vec<Part> {
    let ct = req.header("content-type").unwrap_or("");
    let Some(b) = ct.split(';').filter_map(|p| p.trim().strip_prefix("boundary=")).next() else { return Vec::new() };
    let delim = format!("--{}", b.trim_matches('"')).into_bytes();
    let body = &req.body[..];
    let find = |from: usize| body[from..].windows(delim.len()).position(|w| w == &delim[..]).map(|p| p + from);
    let mut out = Vec::new();
    let Some(mut pos) = find(0) else { return out };
    loop {
        let start = pos + delim.len();
        if body.get(start..start + 2) == Some(b"--") {
            break;
        }
        let Some(next) = find(start) else { break };
        let mut part = &body[start..next];
        part = part.strip_prefix(b"\r\n").unwrap_or(part);
        part = part.strip_suffix(b"\r\n").unwrap_or(part);
        if let Some(h) = part.windows(4).position(|w| w == b"\r\n\r\n") {
            let headers = String::from_utf8_lossy(&part[..h]).to_string();
            let data = part[h + 4..].to_vec();
            let mut name = String::new();
            let mut filename = None;
            for line in headers.lines() {
                if line.to_lowercase().starts_with("content-disposition") {
                    for kv in line.split(';').skip(1) {
                        if let Some((k, v)) = kv.trim().split_once('=') {
                            let v = v.trim().trim_matches('"').to_string();
                            match k.trim() {
                                "name" => name = v,
                                "filename" => filename = Some(v),
                                _ => {}
                            }
                        }
                    }
                }
            }
            out.push(Part { name, filename, data });
        }
        pos = next;
    }
    out
}

/// Every page of the single-page app. The first group is canonical; the rest are older links that
/// web/js/core/router.js redirects to their canonical page.
pub const SPA_PATHS: &[&str] = &[
    "/", "/hub", "/setup", "/setup/controllers", "/setup/connection", "/lighting", "/lighting/matrix", "/lighting/flow", "/studio", "/dashboard", "/club-stats", "/overlay", "/players", "/studio/broadcast",
    "/studio/match", "/studio/players", "/studio/cameras", "/classic", "/power", "/settings", "/index.html", "/home", "/devices", "/wled-devices",
    "/autodarts", "/autodarts-account", "/matrix", "/event-matrix", "/simulator", "/led-simulator", "/power-timers", "/idle", "/idle-mode", "/updates",
    "/updates-backups", "/backups",
];

pub fn register(mut r: Router<S>, web_dir: &Path) -> Router<S> {
    let index = web_dir.join("index.html");
    for p in SPA_PATHS {
        let i = index.clone();
        r = r.route(p, get(move || no_store_file(i.clone())));
    }
    let i = index.clone();
    r = r.route("/setup/controllers/{ip}", get(move || no_store_file(i.clone())));
    let live = web_dir.join("studio").join("live.html");
    r = r.route("/studio/live", get(move || no_store_file(live.clone())));
    let video = web_dir.join("studio").join("tv.html");
    r = r.route("/studio/tv", get(move || no_store_file(video.clone())));
    // The address for any screen: picks the Studio page or the finished video by itself
    let start = web_dir.join("studio").join("start.html");
    let start2 = start.clone();
    r = r.route("/tv", get(move || no_store_file(start.clone())));
    // The QR code's address is all capitals (a smaller code)
    r = r.route("/TV", get(move || no_store_file(start2.clone())));
    let join = web_dir.join("join.html");
    let join_short = join.clone();
    r = r.route("/join", get(move || no_store_file(join.clone())));
    r = r.route("/J", get(move || no_store_file(join_short.clone())));
    let me = web_dir.join("me.html");
    r = r.route("/me", get(move || no_store_file(me.clone())));
    let signup = web_dir.join("signup.html");
    r = r.route("/signup", get(move || no_store_file(signup.clone())));
    // The Overlay page's preview runs the extension's own match screen code
    for name in ["match.js", "i18n.js"] {
        let p = crate::extension::extension_dir().join(name);
        r = r.route(&format!("/bridge/{}", name), get(move || no_store_file(p.clone())));
    }
    let ovp = web_dir.join("studio").join("overlay.html");
    r = r.route("/overlay/preview", get(move || no_store_file(ovp.clone())));
    let tv = web_dir.join("studio").join("tournament.html");
    r = r.route("/tournament/live", get(move || no_store_file(tv.clone())));
    let club_tv = web_dir.join("studio").join("club.html");
    r = r.route("/club/live", get(move || no_store_file(club_tv.clone())));
    let js_dir = web_dir.join("studio").join("js");
    r = r.route(
        "/studio/js/{name}",
        get(move |axum::extract::Path(name): axum::extract::Path<String>| {
            let dir = js_dir.clone();
            async move {
                if !name.ends_with(".js") || name.contains('/') || name.contains("..") {
                    return axum::http::StatusCode::NOT_FOUND.into_response();
                }
                match tokio::fs::read(dir.join(&name)).await {
                    Ok(b) => {
                        let mut resp = Response::new(axum::body::Body::from(b));
                        resp.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/javascript"));
                        resp.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
                        resp
                    }
                    Err(_) => axum::http::StatusCode::NOT_FOUND.into_response(),
                }
            }
        }),
    );
    r.route("/api/auth/status", get(auth::status))
        .route("/api/auth/login", post(auth::login))
        .route("/api/auth/logout", post(auth::logout))
        .route("/api/auth/pin", post(auth::set_pin))
        .route("/api/hub/status", get(hub::hub_status))
        .route("/api/status", get(hub::status))
        .route("/api/setup/checklist", get(hub::setup_checklist))
        .route("/api/config", get(config::get_config).post(config::post_config))
        .route("/api/config/reset", post(config::reset_config))
        .route("/api/ping", get(wled_routes::ping))
        .route("/api/wled/update", post(wled_routes::wled_update))
        .route("/api/wled/preset", get(wled_routes::get_wled_preset).post(wled_routes::save_wled_preset))
        .route("/api/wled/segment-name", post(wled_routes::rename_segment))
        .route("/api/wled/segment-shape", post(wled_routes::segment_shape))
        .route("/api/wled/game-brightness", post(wled_routes::game_brightness))
        .route("/api/wled/effects", get(wled_routes::get_wled_effects))
        .route("/api/wled/preview", post(wled_routes::preview_wled_state))
        .route("/api/wled/setup-preview", post(wled_routes::setup_preview))
        .route("/api/scan/network", get(wled_routes::scan_network))
        .route("/api/protocol/mode", get(wled_routes::get_protocol_mode).post(wled_routes::post_protocol_mode))
        .route("/api/test/effect", post(wled_routes::test_effect))
        .route("/api/test/light", post(wled_routes::test_light))
        .route("/api/test/end", post(wled_routes::test_end))
        .route("/api/power/test_dim", post(power::test_dim))
        .route("/api/power/test_off", post(power::test_off))
        .route("/api/power/test_wake", post(power::test_wake))
        .route("/api/autodarts/login", post(autodarts_routes::login))
        .route("/api/autodarts/logout", post(autodarts_routes::logout))
        .route("/api/autodarts/boards", get(autodarts_routes::boards))
        .route("/api/autodarts/status", get(autodarts_routes::status))
        .route("/api/autodarts/device/code", post(autodarts_routes::device_code))
        .route("/api/autodarts/device/poll", post(autodarts_routes::device_poll))
        .route("/api/autodarts/bridge", get(autodarts_routes::bridge_info))
        .route(crate::security::BRIDGE_WS_PATH, get(autodarts_routes::bridge_ws))
        .route(misc_routes::UPDATE_XML_PATH, get(misc_routes::update_xml))
        .route(misc_routes::CRX_PATH, get(misc_routes::crx))
        .route("/ws/telemetry", get(autodarts_routes::telemetry_ws))
        .route("/api/flow/overview", get(flow_routes::get_overview))
        .route("/api/flow/profile", get(flow_routes::get_profile))
        .route("/api/flow/profile/save", post(flow_routes::save_profile))
        .route("/api/flow/profile/create", post(flow_routes::create_profile))
        .route("/api/flow/profile/delete", post(flow_routes::delete_profile))
        .route("/api/flow/profile/reset", post(flow_routes::reset_profile))
        .route("/api/flow/profile/default", post(flow_routes::set_default))
        .route("/api/flow/assign", post(flow_routes::assign))
        .route("/api/flow/segment/copy", post(flow_routes::segment_copy))
        .route("/api/flow/segment/preset", post(flow_routes::segment_preset))
        .route("/api/flow/segment/restore", post(flow_routes::segment_restore))
        .route("/api/flow/preset/save", post(flow_routes::preset_save))
        .route("/api/flow/preset/delete", post(flow_routes::preset_delete))
        .route("/api/flow/idle/apply", post(flow_routes::apply_idle))
        .route("/api/flow/try", post(flow_routes::try_look))
        .route("/api/flow/preview", post(flow_routes::preview))
        .route("/api/flow/preview/stop", post(flow_routes::preview_stop))
        .route("/api/flow/segment-direction", post(flow_routes::segment_direction))
        .route("/api/flow/standby", post(flow_routes::standby))
        .route("/api/studio", get(studio_routes::get_studio).post(studio_routes::post_studio))
        .route("/api/studio/players", post(studio_routes::save_player))
        .route("/api/studio/players/{id}", post(studio_routes::update_player).merge(delete(studio_routes::delete_player)))
        .route("/api/studio/images/{name}", get(studio_routes::player_image))
        .route("/api/studio/state", get(studio_routes::state))
        .route("/api/studio/raw", get(studio_routes::raw))
        .route("/api/studio/cameras", get(studio_routes::list_cameras))
        .route("/api/studio/stream", get(studio_routes::camera_stream))
        .route("/api/studio/frame", get(studio_routes::camera_frame))
        .route("/api/studio/video", get(studio_routes::camera_video))
        .route("/api/studio/webrtc", post(studio_routes::camera_webrtc))
        .route("/api/studio/webrtc/view", post(studio_routes::camera_webrtc_view))
        .route("/api/studio/tv-info", get(studio_routes::tv_info))
        .route("/api/studio/hls/{height}/{file}", get(studio_routes::tv_hls))
        .route("/api/studio/tv-picture", get(studio_routes::tv_picture))
        .route("/api/studio/tv.ts", get(studio_routes::tv_ts))
        .route("/api/studio/tv-qr", get(studio_routes::tv_qr))
        .route("/api/studio/pc", get(studio_routes::pc_status))
        .route("/api/studio/guard", get(studio_routes::guard_level))
        .route("/api/studio/network/power-save", post(studio_routes::power_save_off))
        .route("/api/studio/dlna", get(studio_routes::dlna_list).post(studio_routes::dlna_control))
        .route("/api/studio/pc-screen", get(studio_routes::pc_screens).post(studio_routes::set_pc_screen))
        .route("/api/studio/outputs/switch", post(studio_routes::output_switch))
        .route("/api/studio/output-stats", post(studio_routes::output_stats))
        .route("/api/studio/outputs", get(studio_routes::outputs))
        .route("/api/studio/output-log", post(studio_routes::output_log))
        .route("/api/studio/clock", get(studio_routes::clock))
        .route("/api/studio/camera-controls", get(studio_routes::get_camera_controls).post(studio_routes::set_camera_controls))
        .route("/api/studio/camera-auto", post(studio_routes::auto_camera_picture))
        .route("/api/studio/cue", post(studio_routes::cue))
        .route("/api/dashboard", get(dashboard_routes::get).post(dashboard_routes::post))
        .route("/api/dashboard/logo", post(dashboard_routes::logo_upload))
        .route("/api/dashboard/logo/{name}", get(dashboard_routes::logo))
        .route("/api/dashboard/hold", post(dashboard_routes::hold))
        .route("/api/club-screen", get(club_screen_routes::get).post(club_screen_routes::post))
        .route("/api/club-screen/logo", post(club_screen_routes::logo_upload))
        .route("/api/club-screen/logo/{name}", get(club_screen_routes::logo))
        .route("/api/club-screen/hold", post(club_screen_routes::hold))
        .route("/api/matrix", get(matrix_routes::get))
        .route("/api/matrix/show", post(matrix_routes::save))
        .route("/api/matrix/preset", get(matrix_routes::get_preset))
        .route("/api/matrix/render", post(matrix_routes::render))
        .route("/api/matrix/live", get(matrix_routes::live))
        .route("/api/matrix/try", post(matrix_routes::try_out))
        .route("/api/matrix/wiring", post(matrix_routes::wiring))
        .route("/api/overlay", get(overlay_routes::get).post(overlay_routes::post))
        .route("/api/look", get(studio_routes::get_look).post(studio_routes::post_look))
        .route("/api/tournament/overlay-logo", get(tournament_routes::overlay_logo))
        .route("/api/presets", get(preset_routes::list).post(preset_routes::create))
        .route("/api/presets/{id}", post(preset_routes::rename).merge(delete(preset_routes::remove)))
        .route("/api/presets/{id}/activate", post(preset_routes::activate))
        .route("/api/studio/remember-name", post(studio_routes::remember_name))
        .route("/api/studio/autodarts", get(studio_routes::autodarts_state))
        .route("/api/studio/autodarts/start", post(studio_routes::autodarts_start))
        .route("/api/tournament/local", get(tournament_routes::local))
        .route("/api/tournament/casual-overlay", post(tournament_routes::casual_overlay))
        .route("/api/tournament/player-camera", post(tournament_routes::player_camera))
        .route("/api/tournament/lobby-settings", get(tournament_routes::get_lobby_settings).post(tournament_routes::post_lobby_settings))
        .route("/api/tournament/demo", get(tournament_routes::demo))
        .route("/api/tournament/discover", get(tournament_routes::discover))
        .route("/api/tournament/preview", post(tournament_routes::preview))
        .route("/api/tournament/lobby-open", post(tournament_routes::lobby_open))
        .route("/api/tournament/lobby", post(tournament_routes::lobby))
        .route("/api/tournament/lobby-start", post(tournament_routes::lobby_start))
        .route("/api/tournament/end", post(tournament_routes::end))
        .route("/api/tournament/join", post(tournament_routes::join))
        .route("/api/tournament/leave", post(tournament_routes::leave))
        .route("/api/tournament/approve", post(tournament_routes::approve))
        .route("/api/tournament/plays", post(tournament_routes::plays))
        .route("/api/tournament/result", post(tournament_routes::result))
        .route("/api/tournament/withdraw", post(tournament_routes::withdraw))
        .route("/api/tournament/distances", post(tournament_routes::distances))
        .route("/api/tournament/assign", post(tournament_routes::assign))
        .route("/api/tournament/replay", post(tournament_routes::replay))
        .route("/api/tournament/rematch", post(tournament_routes::rematch))
        .route("/api/tournament/open", post(tournament_routes::open_match))
        .route("/api/tournament/claim", post(tournament_routes::claim))
        .route("/api/tournament/pick", post(tournament_routes::pick))
        .route("/api/tournament/end-remote", post(tournament_routes::end_remote))
        .route("/api/tournament/end-at", post(tournament_routes::end_at))
        .route("/api/tournament/started", post(tournament_routes::started))
        .route("/api/tournament/name", post(tournament_routes::name))
        .route("/api/tournament/take-over", post(tournament_routes::take_over))
        .route("/api/tournament/export", get(tournament_routes::export))
        .route("/api/tournament/import", post(tournament_routes::import))
        .route(crate::tournament::PEER_WS_PATH, get(tournament_routes::peer_ws))
        .route("/api/join", post(join_routes::join))
        .route("/api/tournament/signup-qr", get(join_routes::signup_qr))
        .route("/api/tournament/signup", get(join_routes::signup_status).post(join_routes::signup))
        .route("/api/club/join-qr", get(join_routes::qr))
        .route("/api/me", get(join_routes::me).post(join_routes::save_me))
        .route("/api/club/state", get(club_routes::state))
        .route("/api/club/members", get(club_routes::members))
        .route("/api/club/member", get(club_routes::member))
        .route("/api/club/coach", get(club_routes::coach))
        .route("/api/club/game", get(club_routes::game))
        .route("/api/club/progress", get(club_routes::progress))
        .route("/api/club/picture", get(club_routes::picture))
        .route("/api/club/leaderboards", get(club_routes::leaderboards))
        .route("/api/club/showcase", get(club_routes::showcase))
        .route("/api/club/unassigned", get(club_routes::unassigned))
        .route("/api/club/assign", post(club_routes::assign))
        .route("/api/club/ignore", post(club_routes::ignore))
        .route("/api/club/delete-game", post(club_routes::delete_game))
        .route("/api/club/demo", post(club_routes::demo))
        .route("/api/club/forget-name", post(club_routes::forget_name))
        .route("/api/club/role", post(club_routes::role))
        .route("/api/club/discover", get(club_routes::discover))
        .route("/api/club/export", get(club_routes::export))
        .route("/api/club/roster", get(club_routes::roster))
        .route("/api/club/games", post(club_routes::games))
        .route("/api/club/decline", post(club_routes::decline))
        .route("/api/club/handover", post(club_routes::handover))
        .route("/api/club/takeover", post(club_routes::takeover))
        .route("/api/club/nudge", post(club_routes::nudge))
        .route("/api/club/network", get(club_routes::network))
        .route("/api/club/name", post(club_routes::name))
        .route("/api/club/rename-pc", post(club_routes::rename_pc))
        .route("/api/club/forget-pc", post(club_routes::forget_pc))
        .route("/api/classic", get(misc_routes::get_classic).post(misc_routes::post_classic))
        .route("/api/classic/test", post(misc_routes::test_classic))
        .route("/api/{*rest}", axum::routing::any(|| async { json_status(404, crate::errors::error_body("NOT_FOUND", "Unknown API endpoint", None, false, None)) }))
}
