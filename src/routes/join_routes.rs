//! /join: a QR code on a poster or screen lets a player add themselves to the roster from their
//! phone (same network). /api/join is public (no PIN): joining is the point. /api/club/join-qr gives the QR for the app and the extension.
//! /join also lists the members: a member picks themselves and changes their own details and picture
//! on /me (/api/me, public too); the name stays with the mods, games are matched by it.

use super::*;
use crate::studio::{self, PlayerError};

const JOIN_FIELDS: [&str; 2] = ["nickname", "country"];
/// What a member may change about themselves on /me: everything but the name and alias
const ME_FIELDS: [&str; 11] = ["nickname", "country", "club", "hometown", "hand", "dart_weight", "favourite_double", "playing_since", "stat_average", "stat_180s", "stat_best_checkout"];

/// The address the QR code opens: this PC in the local network. /J is /join (join, or pick
/// yourself and edit your profile), short and in capitals so the code stays small
pub async fn qr(State(s): State<S>) -> ApiResult {
    qr_for(&s, "/J")
}

/// The tournament lobby's QR: players put themselves on the list (/signup)
pub async fn signup_qr(State(s): State<S>) -> ApiResult {
    qr_for(&s, "/signup")
}

/// The roster entry for a member id (on a board: its copy of the club PC's roster)
fn member_of(s: &S, id: &str) -> Result<Obj, AppError> {
    crate::py::arr(s.studio.load_settings().get("players")).iter().find(|p| !id.is_empty() && p["id"] == json!(id)).and_then(|p| p.as_object().cloned()).ok_or_else(|| AppError::not_found("Player not found"))
}

/// What /me shows: the member's name ("Odin B.": no family names on the phone pages), picture and
/// the fields they may change. Without an id: every member, for /join's "pick yourself" list
pub async fn me(State(s): State<S>, req: Req) -> ApiResult {
    if req.q_or("id", "").is_empty() {
        let all = s.studio.load_settings();
        let shorts = studio::short_names(crate::py::arr(all.get("players")));
        let list: Vec<Value> = crate::py::arr(all.get("players")).iter().map(|p| json!({"id": p["id"], "name": shorts.get(&crate::py::py_str(&p["id"])), "nickname": p.get("nickname").cloned().unwrap_or(json!("")), "image": p.get("image").cloned().unwrap_or(json!(""))})).collect();
        return ok(json!({"status": "ok", "players": list}));
    }
    let p = member_of(&s, req.q_or("id", ""))?;
    let short = studio::short_names(crate::py::arr(s.studio.load_settings().get("players"))).remove(&crate::py::py_str(&p["id"])).unwrap_or_default();
    let mut out = crate::obj! {"id" => p["id"].clone(), "name" => short, "image" => p.get("image").cloned().unwrap_or(json!(""))};
    for k in ME_FIELDS {
        out.insert(k.into(), p.get(k).cloned().unwrap_or(json!("")));
    }
    ok(json!({"status": "ok", "player": out}))
}

/// A member saves their own details from /me; anything not on the form stays as it was
pub async fn save_me(State(s): State<S>, req: Req) -> ApiResult {
    if s.club.is_board() {
        let ctype = req.header("content-type").unwrap_or("application/json").to_string();
        return s.club.forward("POST", "/api/me".into(), ctype, req.body.to_vec()).await.map(ok).map_err(AppError::validation).and_then(|r| r);
    }
    if !req.header("content-type").unwrap_or("").starts_with("multipart/") {
        return Err(AppError::validation("Expected a multipart form"));
    }
    let (mut id, mut fields, mut image) = (String::new(), crate::obj! {}, None);
    for part in parse_multipart(&req) {
        if part.name == "image" && part.filename.is_some() {
            if part.data.len() > studio::MAX_IMAGE_BYTES {
                return Err(AppError::validation("Picture is larger than 5 MB"));
            }
            if !part.data.is_empty() {
                image = Some(part.data);
            }
        } else if part.name == "id" {
            id = String::from_utf8_lossy(&part.data).trim().to_string();
        } else if ME_FIELDS.contains(&part.name.as_str()) {
            fields.insert(part.name, json!(String::from_utf8_lossy(&part.data).trim().chars().take(80).collect::<String>()));
        }
    }
    let p = member_of(&s, &id)?;
    let mut profile: Obj = studio::PROFILE_FIELDS.iter().map(|(k, _)| (k.to_string(), p.get(*k).cloned().unwrap_or(json!("")))).collect();
    profile.extend(fields);
    let name = crate::py::py_str(&p["name"]);
    let st = Arc::clone(&s.studio);
    let r = tokio::task::spawn_blocking(move || st.upsert_player(Some(&id), &name, &profile, image)).await.map_err(|_| AppError::internal("Could not save"))?;
    let p = r.map_err(player_error)?;
    ok(json!({"status": "ok", "name": p["name"]}))
}

fn player_error(e: PlayerError) -> AppError {
    match e {
        PlayerError::Invalid(m) => AppError::validation(m),
        PlayerError::NotFound => AppError::not_found("Player not found"),
    }
}

pub async fn signup_status(State(s): State<S>) -> ApiResult {
    ok(s.tournaments.signup_view())
}

pub async fn signup(State(s): State<S>, req: Req) -> ApiResult {
    let b = req.json()?;
    let name = s.tournaments.phone_signup(&b.get("name").map(crate::py::py_str).unwrap_or_default()).map_err(AppError::validation)?;
    ok(json!({"status": "ok", "name": name}))
}

fn qr_for(s: &S, path: &str) -> ApiResult {
    let (ip, port) = (studio_routes::lan_ip(), s.tournaments.port());
    let url = format!("http://{}:{}{}", ip, port, path);
    // Capitals, digits and ":/." fit the QR's denser alphanumeric mode: fewer, bigger squares
    let code = format!("HTTP://{}:{}{}", ip.to_uppercase(), port, path);
    let svg = qrcode::QrCode::new(code.as_bytes())
        .map_err(|_| AppError::internal("Could not make the QR code"))?
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(240, 240)
        .quiet_zone(true)
        .dark_color(qrcode::render::svg::Color("#000000"))
        .light_color(qrcode::render::svg::Color("#ffffff"))
        .build();
    ok(json!({"status": "ok", "url": url, "svg": svg}))
}

/// A new player from a phone: name, nickname, country and picture
pub async fn join(State(s): State<S>, req: Req) -> ApiResult {
    if s.club.is_board() {
        let ctype = req.header("content-type").unwrap_or("application/json").to_string();
        return s.club.forward("POST", "/api/join".into(), ctype, req.body.to_vec()).await.map(ok).map_err(AppError::validation).and_then(|r| r);
    }
    if !req.header("content-type").unwrap_or("").starts_with("multipart/") {
        return Err(AppError::validation("Expected a multipart form"));
    }
    let mut name = String::new();
    let mut fields = crate::obj! {};
    let mut image = None;
    for part in parse_multipart(&req) {
        if part.name == "image" && part.filename.is_some() {
            if part.data.len() > studio::MAX_IMAGE_BYTES {
                return Err(AppError::validation("Picture is larger than 5 MB"));
            }
            if !part.data.is_empty() {
                image = Some(part.data);
            }
        } else if part.name == "name" || JOIN_FIELDS.contains(&part.name.as_str()) {
            let t: String = String::from_utf8_lossy(&part.data).trim().chars().take(80).collect();
            if part.name == "name" {
                name = t;
            } else {
                fields.insert(part.name, json!(t));
            }
        }
    }
    if name.is_empty() {
        return Err(AppError::validation("Please enter your name"));
    }
    let taken = |p: &Value, n: &str| [&p["name"], &p["alias"]].iter().any(|v| !crate::py::py_str(v).is_empty() && crate::py::py_str(v).to_lowercase() == n.to_lowercase());
    let all = s.studio.load_settings();
    if crate::py::arr(all.get("players")).iter().any(|p| taken(p, &name)) {
        return Err(AppError::validation("That name is already on the list. Ask the club to link your account if it is you."));
    }
    let st = Arc::clone(&s.studio);
    let r = tokio::task::spawn_blocking(move || st.upsert_player(None, &name, &fields, image)).await.map_err(|_| AppError::internal("Could not save"))?;
    let p = r.map_err(player_error)?;
    ok(json!({"status": "ok", "name": p["name"]}))
}
