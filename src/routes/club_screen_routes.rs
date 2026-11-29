//! /api/club-screen: Club Stats' settings, its own logo and "on all TVs now" (src/club_screen.rs);
//! web/studio/club.html reads them, web/js/features/club-stats.js edits them. The numbers come from
//! /api/club/showcase (club_routes.rs).

use super::*;
use crate::club_screen;
use axum::body::Body;
use axum::extract::Path;

/// The settings with the look in force (its own, or the shared one: src/look.rs), the Dashboard's
/// event logo for logo "event", what the TVs hold now and the address to open on a TV
fn view(req: &Req, settings: crate::py::Obj) -> Value {
    let mut out = crate::obj! {"status" => "ok"};
    out.extend(settings);
    let (theme, accent) = crate::look::of("club");
    out.insert("theme".into(), json!(theme));
    out.insert("accent".into(), json!(accent));
    out.insert("event_logo".into(), json!(get_str(&crate::dashboard::Dashboard::new().load(), "logo", "")));
    out.insert("hold".into(), club_screen::hold());
    let ip = studio_routes::lan_ip();
    let port = req.header("host").and_then(|h| h.rsplit_once(':')).and_then(|(_, p)| p.parse::<u16>().ok()).unwrap_or(80);
    out.insert("tv_url".into(), json!(if ip.is_empty() { String::new() } else { format!("http://{}:{}/club/live", ip, port) }));
    Value::Object(out)
}

pub async fn get(req: Req) -> ApiResult {
    ok(view(&req, club_screen::load()))
}

pub async fn post(req: Req) -> ApiResult {
    let settings = club_screen::save(&req.json()?).map_err(AppError::persistence)?;
    ok(view(&req, settings))
}

pub async fn logo_upload(req: Req) -> ApiResult {
    let part = parse_multipart(&req).into_iter().find(|p| p.name == "logo" && !p.data.is_empty()).ok_or_else(|| AppError::validation("No picture sent"))?;
    let settings = club_screen::set_logo(&part.data).map_err(AppError::validation)?;
    ok(view(&req, settings))
}

pub async fn logo(Path(name): Path<String>) -> ApiResult {
    let p = club_screen::logo_path(&name).ok_or_else(|| AppError::not_found("Logo not found"))?;
    let b = tokio::fs::read(&p).await.map_err(|_| AppError::not_found("Logo not found"))?;
    let mut r = Response::new(Body::from(b));
    r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(crate::studio::image_mime(&name)));
    r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=86400"));
    Ok(r)
}

/// Every TV shows this scene until it is set back to "" (the rotation)
pub async fn hold(req: Req) -> ApiResult {
    let scene = get_str(&req.json()?, "scene", "");
    let hold = club_screen::set_hold(&scene).map_err(AppError::validation)?;
    ok(json!({"status": "ok", "hold": hold}))
}
