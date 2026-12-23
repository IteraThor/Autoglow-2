//! Follows the game for every matrix and decides which controllers stream.
//!
//! A controller with only matrices keeps showing its idle pages when nobody plays. With an RGB strip beside the
//! matrix it streams during a match only: between games WLED plays the strip's waiting lights on all its LEDs.

use super::canvas::Rgb;
use super::layout::MatrixLayout;
use super::picture::{Live, Mode, Moment, Picture};
use super::show::{key, priority, Card, Show, ShowStorage};
use super::Panel;
use crate::engine::{is_pwm_segment, Engine};
use crate::game_flow::player_colour_index;
use crate::led_thread::wall;
use crate::models::{DartEvent, DartEventType, DeviceConfig, ProtocolMode};
use crate::wled::WledDriver;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::Duration;

struct State {
    mode: Mode,
    pictures: BTreeMap<String, Picture>,
    /// Trying something out: shown instead until then
    tries: HashMap<String, (Picture, f64)>,
    /// Controllers left alone for a while (the setup guide tests their LEDs), until when
    paused: HashMap<String, f64>,
}

pub struct MatrixRuntime {
    pub shows: ShowStorage,
    st: Mutex<State>,
    gate: tokio::sync::Mutex<()>,
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Want {
    Game,
    Idle,
    Nothing,
}

/// (segment id, layout) of a controller's matrices
pub fn matrices(d: &DeviceConfig) -> Vec<(i64, MatrixLayout)> {
    d.segments.iter().filter(|s| !is_pwm_segment(s)).filter_map(|s| s.matrix.clone().map(|m| (s.id, m))).collect()
}

/// No RGB strip on this controller, only matrices (light strips do not count)
pub fn only_matrices(d: &DeviceConfig) -> bool {
    let mut rgb = d.segments.iter().filter(|s| !is_pwm_segment(s)).peekable();
    rgb.peek().is_some() && rgb.all(|s| s.matrix.is_some())
}

/// The darts as they are said: "20" for a single 20
pub fn dart_name(label: &str) -> String {
    match label {
        "MISS" | "Miss" | "M" | "" => "0".into(),
        "BULL" | "Bull" | "DB" => "BULL".into(),
        "SB" => "25".into(),
        l => l.strip_prefix('S').filter(|n| n.parse::<i64>().is_ok()).unwrap_or(l).to_string(),
    }
}

/// The card a dart or a finished visit plays, the first one that is on
pub fn hit_card(event: &DartEvent, thrown: usize, show: &Show) -> Option<(String, Card)> {
    use DartEventType::*;
    let total = event.round_score.unwrap_or(0);
    let done = thrown == 3;
    let mut ids: Vec<&str> = Vec::new();
    match event.kind() {
        Bust if event.segment_number != Some(0) => ids.push("bust"),
        k => {
            if done && k != Bust {
                if let Some(r) = show.scores.iter().find(|r| r.card.on && r.score == total) {
                    return Some(("own".into(), r.card.clone()));
                }
            }
            if k == Score180 {
                ids.push("s180");
            }
            if done && total == 26 {
                ids.push("s26");
            }
            if (140..=180).contains(&total) {
                ids.push("ton40");
            }
            if (100..=180).contains(&total) {
                ids.push("ton");
            }
            if done && (60..=180).contains(&total) {
                ids.push("s60");
            }
            ids.push(match k {
                Bust => "miss",
                Double => "double",
                Triple | Score180 => "triple",
                Bullseye => "bull",
                Single => "single",
                _ => return None,
            });
        }
    }
    ids.into_iter().find_map(|id| show.moments.get(id).filter(|c| c.on).map(|c| (id.to_string(), c.clone())))
}

impl MatrixRuntime {
    pub fn new(shows: ShowStorage) -> MatrixRuntime {
        MatrixRuntime {
            shows,
            st: Mutex::new(State { mode: Mode::Idle, pictures: BTreeMap::new(), tries: HashMap::new(), paused: HashMap::new() }),
            gate: tokio::sync::Mutex::new(()),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.st.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Follow the game until the program ends
    pub async fn run(eng: Arc<Engine>) {
        loop {
            tokio::time::sleep(Duration::from_millis(200)).await;
            if eng.active_devices().iter().any(|d| !matrices(d).is_empty()) {
                eng.matrix.refresh(&eng);
                eng.matrix.apply(&eng).await;
            }
        }
    }

    /// The player colours of the first RGB strip's lighting profile (else the default one), so both match
    pub fn colors(eng: &Engine) -> impl Fn(usize, &[String]) -> Rgb {
        let strip = eng.active_devices().iter().find_map(|d| d.segments.iter().find(|s| !is_pwm_segment(s) && s.matrix.is_none()).map(|s| (d.ip.clone(), s.id)));
        let flow = eng.flows.get_for_segment(strip.as_ref().map(|s| s.0.as_str()), strip.as_ref().map(|s| s.1));
        move |i: usize, names: &[String]| {
            let c = flow.players.get(player_colour_index(names, Some(i as i64), &flow)).map(|p| p.color).filter(|c| !c.is_black());
            c.map_or([0.0, 255.0, 150.0], |c| [c.r as f32, c.g as f32, c.b as f32])
        }
    }

    /// Take over the game's current state
    pub fn refresh(&self, eng: &Engine) {
        let now = wall();
        let mut boards = None;
        let mut seen = Mode::Idle;
        if let Some(ad) = &eng.autodarts {
            let b = ad.lock();
            if let Some(bo) = b.bull_off_view().and_then(|v| crate::studio::build_bull_off(Some(v))) {
                seen = Mode::BullOff;
                boards = Some(bo);
            } else if b.active_match_id().is_some() {
                seen = if b.match_finished() { Mode::Over } else { Mode::Turn };
                boards = b.last_match_state.as_ref().map(|s| crate::studio::build_scoreboard(Some(s), true, ""));
            } else if let Some(l) = crate::studio::build_lobby(b.open_lobby()) {
                if crate::py::arr(l.get("players")).len() > 1 {
                    seen = Mode::Lobby;
                    boards = Some(l);
                }
            }
        }
        let colors = Self::colors(eng);
        let mut st = self.lock();
        st.mode = seen;
        st.paused.retain(|_, until| *until > now);
        st.tries.retain(|_, (_, until)| *until > now);
        let mut keep = Vec::new();
        for d in eng.active_devices() {
            for (seg, _) in matrices(&d) {
                let k = key(&d.ip, seg);
                let show = self.shows.get(&k);
                let pic = st.pictures.entry(k.clone()).or_insert_with(|| Picture::new(Arc::clone(&show), now));
                pic.show = show;
                pic.set_mode(seen, now);
                if let Some(b) = &boards {
                    let mut live = Live::from_scoreboard(b, &colors);
                    live.darts.iter_mut().chain(live.checkout.iter_mut()).for_each(|d| *d = dart_name(d));
                    if *pic.live != live {
                        pic.set_live(Arc::new(live), now);
                    }
                }
                keep.push(k);
            }
        }
        st.pictures.retain(|k, _| keep.contains(k));
    }

    /// A game event: the moment it plays on every matrix
    pub async fn handle(&self, eng: &Arc<Engine>, event: &DartEvent) {
        use DartEventType::*;
        if !eng.active_devices().iter().any(|d| !matrices(d).is_empty()) {
            return;
        }
        self.refresh(eng);
        let now = wall();
        {
            let mut st = self.lock();
            for pic in st.pictures.values_mut() {
                if matches!(event.kind(), BullOffStart | GameIdle) {
                    pic.drop_opening();
                }
                let live = Arc::clone(&pic.live);
                let who = event.player_name.as_ref().and_then(|n| live.players.iter().find(|p| p.name.eq_ignore_ascii_case(n.trim()))).or_else(|| live.me());
                let show = Arc::clone(&pic.show);
                let one = |id: &str| show.moments.get(id).filter(|c| c.on).map(|c| (id.to_string(), c.clone()));
                let found = match event.kind() {
                    GameStart => one("game_start"),
                    BullOffStart => one("bull_off"),
                    Throw => match who.and_then(|p| p.score) {
                        Some(2) if one("madhouse").is_some() => one("madhouse"),
                        _ if !live.checkout.is_empty() => one("finish").or_else(|| one("turn")),
                        _ => one("turn"),
                    },
                    Takeout if !live.darts.is_empty() => one("takeout"),
                    LegWon => one("leg_won"),
                    MatchWon => one("match_won"),
                    Single | Double | Triple | Bullseye | Score180 | Bust => hit_card(event, live.darts.len(), &show),
                    _ => None,
                };
                let Some((id, card)) = found else { continue };
                let mut more = vec![("name", event.player_name.clone().or_else(|| who.map(|p| p.name.clone())).unwrap_or_default())];
                if let Some(d) = &event.segment_name {
                    more.push(("dart", dart_name(d)));
                }
                if let Some(t) = event.round_score {
                    more.push(("total", t.to_string()));
                }
                let color = super::canvas::hex(&card.color).unwrap_or_else(|| who.map_or(super::canvas::WHITE, |p| p.color));
                let text = live.fill(&card.text, &more);
                let mut darts = live.darts_at();
                if let (true, Some(d)) = (darts.is_empty(), &event.segment_name) {
                    darts.push((dart_name(d), None));
                }
                pic.push(Moment { text, color, start: now, priority: priority(&id), card, darts, checkout: live.checkout.clone() }, now);
            }
        }
        let asleep = {
            let s = eng.state();
            s.is_board_off || s.is_board_dimmed
        };
        if asleep && !matches!(event.kind(), GameIdle | Calibrating | ManualReset | TakeoutInProgress) {
            eng.wake_up(ProtocolMode::ActiveUdp).await;
        }
        self.apply(eng).await;
    }

    fn want(st: &State, d: &DeviceConfig, asleep: bool, now: f64) -> Want {
        if st.paused.contains_key(&d.ip) || asleep {
            return Want::Nothing;
        }
        let keys: Vec<String> = matrices(d).iter().map(|(s, _)| key(&d.ip, *s)).collect();
        if keys.is_empty() {
            return Want::Nothing;
        }
        if keys.iter().any(|k| st.tries.contains_key(k)) {
            return Want::Game;
        }
        let alone = only_matrices(d);
        let playing = keys.iter().filter_map(|k| st.pictures.get(k)).any(|p| p.playing(now));
        match st.mode {
            Mode::Turn | Mode::BullOff => Want::Game,
            Mode::Over if alone => Want::Game,
            _ if alone && playing => Want::Game,
            Mode::Idle | Mode::Lobby if alone && (st.mode == Mode::Lobby || keys.iter().filter_map(|k| st.pictures.get(k)).any(|p| p.show.idle_on)) => Want::Idle,
            _ => Want::Nothing,
        }
    }

    fn asleep(eng: &Engine, ip: &str) -> bool {
        let s = eng.state();
        s.is_board_off || s.is_board_dimmed || s.off_ips.contains(ip)
    }

    /// Whether a controller goes on streaming when the strips go back to their waiting lights
    pub fn holds(&self, eng: &Engine, d: &DeviceConfig) -> bool {
        only_matrices(d) && Self::want(&self.lock(), d, Self::asleep(eng, &d.ip), wall()) != Want::Nothing
    }

    /// Start, feed or release the controllers
    pub async fn apply(&self, eng: &Arc<Engine>) {
        let _one = self.gate.lock().await;
        for d in eng.active_devices() {
            let panels = matrices(&d);
            let Some(drv) = eng.get_driver(Some(&d.ip)) else { continue };
            if panels.is_empty() {
                continue;
            }
            let want = Self::want(&self.lock(), &d, Self::asleep(eng, &d.ip), wall());
            let streaming = drv.protocol_mode() == ProtocolMode::ActiveUdp;
            match want {
                Want::Game if !streaming || drv.matrix_idle() => {
                    let spot = eng.cfg().game_mode_spotlight_brightness;
                    drv.transition_to_udp_mode(Some(spot));
                }
                Want::Idle if !streaming || !drv.matrix_idle() => {
                    // Between games the light strips on this controller keep their normal brightness
                    let light = if streaming { eng.cfg().global_brightness } else { eng.state().current_illumination };
                    drv.transition_to_udp_mode(None);
                    drv.set_matrix_idle();
                    drv.set_board_light(light, None).await;
                }
                Want::Nothing if streaming && only_matrices(&d) => {
                    drv.transition_to_http_mode(1).await;
                    continue;
                }
                _ => {}
            }
            if drv.protocol_mode() == ProtocolMode::ActiveUdp {
                self.feed(&drv, &d.ip, &panels);
            }
        }
    }

    fn feed(&self, drv: &Arc<WledDriver>, ip: &str, panels: &[(i64, MatrixLayout)]) {
        let list = {
            let st = self.lock();
            panels
                .iter()
                .filter_map(|(seg, layout)| {
                    let k = key(ip, *seg);
                    let picture = st.tries.get(&k).map(|t| &t.0).or_else(|| st.pictures.get(&k))?.clone();
                    Some((*seg, Arc::new(Panel { layout: layout.clone(), picture })))
                })
                .collect()
        };
        drv.matrix_show(list);
    }

    /// Show something for a while; back to normal by itself
    pub async fn try_out(&self, eng: &Arc<Engine>, key: &str, picture: Picture, secs: f64) {
        let asleep = {
            let s = eng.state();
            s.is_board_off || s.is_board_dimmed
        };
        if asleep {
            eng.wake_up(ProtocolMode::IdleHttp).await;
        }
        let until = wall() + secs;
        let ip = key.split('|').next().unwrap_or("").to_string();
        {
            let mut st = self.lock();
            st.paused.remove(&ip);
            st.tries.insert(key.into(), (picture, until));
        }
        self.apply(eng).await;
        // With an RGB strip on the same controller nobody else puts its waiting lights back
        let Some(d) = eng.active_devices().into_iter().find(|d| d.ip == ip).filter(|d| !only_matrices(d)) else { return };
        let eng = Arc::clone(eng);
        let k = key.to_string();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs_f64(secs + 0.1)).await;
            let more = eng.matrix.lock().tries.get(&k).map_or(false, |t| t.1 > wall());
            let match_on = eng.autodarts.as_ref().map_or(false, |a| a.active_match_id().is_some());
            if !more && !match_on {
                if let Some(drv) = eng.get_driver(Some(&d.ip)) {
                    drv.transition_to_http_mode(1).await;
                }
            }
        });
    }

    /// Leave a controller's LEDs alone for a while (light tests of the setup guide)
    pub async fn pause(&self, eng: &Arc<Engine>, ip: &str, secs: f64) {
        self.lock().paused.insert(ip.trim().into(), wall() + secs);
        if eng.active_devices().iter().any(|d| d.ip == ip && !matrices(d).is_empty()) {
            let Some(drv) = eng.get_driver(Some(ip)) else { return };
            if drv.protocol_mode() == ProtocolMode::ActiveUdp {
                let _one = self.gate.lock().await;
                drv.transition_to_http_mode(1).await;
            }
        }
    }

    /// What a matrix shows right now (r, g, b line by line), and whether that is on its LEDs
    pub fn now_showing(&self, key: &str, w: i64, h: i64) -> Option<Vec<u8>> {
        let st = self.lock();
        let p = st.tries.get(key).map(|t| &t.0).or_else(|| st.pictures.get(key))?;
        Some(p.draw(w, h, wall()))
    }
}
