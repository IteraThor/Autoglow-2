//! Studio cameras over WebRTC, for outputs that cannot decode H.264 themselves.
//!
//! A TV or phone opens the output as http://<LAN address>, which browsers do not count as a secure
//! context: no WebCodecs, so the H.264 of studio_video.rs could not be played there and those outputs
//! got MJPEG, ten times the data (too much for WiFi). WebRTC needs no secure context, and TVs and phones
//! play its H.264 with their video chip. The browser posts an SDP offer; AutoGlow answers with its LAN
//! addresses (ICE lite: the browser checks them and the first one that answers is used), then sends the
//! frames of the camera's H.264 encoder (studio_video.rs, a step of its quality ladder) as RTP. str0m
//! does the WebRTC part (ICE, DTLS, SRTP, packets, resends of lost packets, bandwidth estimate); this
//! file moves the bytes and picks the step.

use crate::studio_video::{H264Camera, VideoHub, ViewerHandle, LADDER};
use log::{info, warn};
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, Once};
use std::time::{Duration, Instant};
use str0m::bwe::{Bitrate, BweKind};
use str0m::change::SdpOffer;
use str0m::format::Codec;
use str0m::media::{Frequency, MediaTime, Mid, Pt};
use str0m::net::{Protocol, Receive};
use str0m::{Candidate, Event, IceConnectionState, Input, Output, Rtc, RtcConfig};
use tokio::net::UdpSocket;
use tokio::sync::mpsc;

/// The browser must connect within this time
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// A browser sends at least a consent check every few seconds; silence this long means it is gone
const PEER_SILENT: Duration = Duration::from_secs(20);

fn install_crypto() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| str0m::crypto::from_feature_flags().install_process_default());
}

/// The addresses a browser in the network can reach this computer on
fn local_ips() -> Vec<IpAddr> {
    let mut ips: Vec<IpAddr> = Vec::new();
    let found = crate::discovery::interface_ipv4s().into_iter().chain(crate::discovery::primary_ipv4());
    for ip in found {
        let o = ip.octets();
        // Not localhost, link-local or Docker/WSL bridges
        if ip.is_loopback() || ip.is_link_local() || ip.is_unspecified() || (o[0] == 172 && (16..=31).contains(&o[1])) {
            continue;
        }
        if !ips.contains(&IpAddr::V4(ip)) {
            ips.push(IpAddr::V4(ip));
        }
    }
    ips
}

/// SPS and PPS of the stream (from the avcC box of the MP4 init segment) as Annex B: they go in
/// front of every keyframe, so a viewer can start at any of them
fn parameter_sets(init: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let Some(i) = init.windows(4).position(|w| w == b"avcC") else { return out };
    let b = &init[i + 4..];
    if b.len() < 6 {
        return out;
    }
    let mut pos = 5;
    let take = |count: usize, pos: &mut usize, out: &mut Vec<u8>| {
        for _ in 0..count {
            if *pos + 2 > b.len() {
                return;
            }
            let len = u16::from_be_bytes([b[*pos], b[*pos + 1]]) as usize;
            *pos += 2;
            if *pos + len > b.len() {
                return;
            }
            out.extend([0, 0, 0, 1]);
            out.extend(&b[*pos..*pos + len]);
            *pos += len;
        }
    };
    let sps = (b[pos] & 0x1f) as usize;
    pos += 1;
    take(sps, &mut pos, &mut out);
    if pos < b.len() {
        let pps = b[pos] as usize;
        pos += 1;
        take(pps, &mut pos, &mut out);
    }
    out
}

/// One frame of studio_video.rs (stamp box, moof, mdat with length-prefixed NAL units) as Annex B,
/// and whether it is a keyframe
pub(crate) fn annex_b(frag: &[u8]) -> Option<(Vec<u8>, bool)> {
    let mut pos = 0usize;
    while pos + 8 <= frag.len() {
        let size = u32::from_be_bytes(frag[pos..pos + 4].try_into().ok()?) as usize;
        if size < 8 || pos + size > frag.len() {
            return None;
        }
        if &frag[pos + 4..pos + 8] == b"mdat" {
            let mdat = &frag[pos + 8..pos + size];
            let mut out = Vec::with_capacity(mdat.len() + 16);
            let mut key = false;
            let mut p = 0usize;
            while p + 4 <= mdat.len() {
                let len = u32::from_be_bytes(mdat[p..p + 4].try_into().ok()?) as usize;
                p += 4;
                if len == 0 || p + len > mdat.len() {
                    break;
                }
                key |= mdat[p] & 0x1f == 5;
                out.extend([0, 0, 0, 1]);
                out.extend(&mdat[p..p + len]);
                p += len;
            }
            return Some((out, key));
        }
        pos += size;
    }
    None
}

/// The H.264 payload type to send with: the browser's High profile entry (the encoder makes High),
/// else Main, else any H.264 with packetization mode 1
fn pick_pt<'a>(params: impl Iterator<Item = &'a str0m::format::PayloadParams>) -> Option<Pt> {
    let mut best: Option<(u8, Pt)> = None;
    for p in params {
        let spec = p.spec();
        if spec.codec != Codec::H264 || spec.format.packetization_mode != Some(1) {
            continue;
        }
        let profile = spec.format.profile_level_id.map(|v| (v >> 16) as u8).unwrap_or(0);
        let rank = match profile {
            0x64 => 3,
            0x4d => 2,
            _ => 1,
        };
        if best.map_or(true, |(r, _)| rank > r) {
            best = Some((rank, p.pt()));
        }
    }
    best.map(|(_, pt)| pt)
}

// --- Quality steps ------------------------------------------------------------------------------------
// A viewer gets the step (LADDER in studio_video.rs) that both fits its network (the bandwidth str0m
// estimates from the browser's transport feedback) and is not sharper than the camera is shown on its
// screen (the page tells us how many picture lines it needs, POST /api/studio/webrtc/view). A step
// change opens that step's encoder and switches at its first keyframe: no gap, no broken picture.

/// Start estimate before the first measurement (the 720p step)
const START_KBPS: u32 = 3000;
/// A step is kept while the estimate stays above this share of its bitrate, and a better step is taken
/// once the estimate reaches its full bitrate. The estimate only probes a little above what is sent
/// (about 5 Mbit/s while a dark 720p picture sends 0.3), so asking for more room would never let the
/// top step in; the gap between the two keeps a wobbling estimate from switching back and forth.
const KEEP_AT: f32 = 0.9;
const UP_AT: f32 = 1.0;
/// How much bandwidth the estimate looks for: twice the top step
const PROBE_GOAL_KBPS: u32 = LADDER[0].kbps * 2;
/// The first estimates after connecting are still guesses: no step down for the network before this
const SETTLE: Duration = Duration::from_secs(6);
/// Without bandwidth feedback after this long (old browsers): the screen size alone decides
const NO_FEEDBACK: Duration = Duration::from_secs(6);
/// How long a better step must stay possible before switching up because of the network; a bigger
/// picture on screen switches up at once. When the network takes a step away again soon after, the
/// next try waits twice as long (up to UP_HOLD_MAX), so a wobbling estimate does not flip the picture
/// back and forth; a step that holds for STEP_SETTLED starts over at UP_HOLD.
const UP_HOLD: Duration = Duration::from_secs(4);
const UP_HOLD_MAX: Duration = Duration::from_secs(64);
const STEP_SETTLED: Duration = Duration::from_secs(60);
/// Too little bandwidth: down soon (a busy PC makes short dips); only a smaller picture: down after a
/// while (layouts switch back)
const DOWN_HOLD_NETWORK: Duration = Duration::from_millis(2500);
const DOWN_HOLD_SIZE: Duration = Duration::from_secs(8);
/// A step whose encoder failed is not tried again for this long
const FAILED_COOLDOWN: Duration = Duration::from_secs(20);

/// The smallest step that still has `want` picture lines (the biggest step when even that is too small)
pub fn size_step(want: u32) -> usize {
    LADDER.iter().rposition(|s| s.height >= want).unwrap_or(0)
}

/// The best step the network carries, seen from the step sent now (the smallest when none fits)
pub fn network_step(estimate_kbps: u32, now: usize) -> usize {
    let est = estimate_kbps as f32;
    let mut step = now.min(LADDER.len() - 1);
    while step + 1 < LADDER.len() && est < LADDER[step].kbps as f32 * KEEP_AT {
        step += 1;
    }
    while step > 0 && est >= LADDER[step - 1].kbps as f32 * UP_AT {
        step -= 1;
    }
    step
}

/// What a session needs to open its camera at any step
pub struct Source {
    pub video: Arc<VideoHub>,
    pub cam_id: String,
    pub res: String,
    pub fps: i64,
    pub controls: Vec<(u32, i32)>,
    pub delay: f64,
    /// The whole Studio drawn by this PC (studio_render.rs) instead of the camera
    pub render: bool,
}

impl Source {
    pub fn open(&self, step: usize) -> Arc<H264Camera> {
        if self.render {
            return self.video.render(step);
        }
        self.video.get(&self.cam_id, &self.res, self.fps, self.controls.clone(), self.delay, Some(step))
    }
}

/// The camera at one step, as this session receives it
pub struct Sub {
    cam: Arc<H264Camera>,
    viewer: ViewerHandle,
    step: usize,
    params: Vec<u8>,
}

impl Sub {
    pub fn new(cam: Arc<H264Camera>, viewer: ViewerHandle, step: usize) -> Sub {
        let params = cam.init_codec().0.map(|i| parameter_sets(&i)).unwrap_or_default();
        Sub { cam, viewer, step, params }
    }
}

// --- Sessions: what the page asks for, and what it gets (GET /api/studio/webrtc/sessions) -------------
pub struct SessionInfo {
    pub id: u64,
    pub client: String,
    pub camera: String,
    started: Instant,
    want: AtomicU32,
    step: AtomicUsize,
    estimate_kbps: AtomicU32,
    sent_kbps: AtomicU32,
    loss_permille: AtomicU32,
    rtt_ms: AtomicU32,
    nacks: AtomicU64,
    plis: AtomicU64,
    frames: AtomicU64,
    switches: AtomicU32,
    connected: AtomicBool,
}

static SESSIONS: Mutex<Vec<Arc<SessionInfo>>> = Mutex::new(Vec::new());
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// The page's camera is now shown this many picture lines high (on its screen, in device pixels)
pub fn set_want(id: u64, lines: u32) -> bool {
    let list = SESSIONS.lock().unwrap();
    match list.iter().find(|s| s.id == id) {
        Some(s) => {
            s.want.store(lines.clamp(1, 4320), Ordering::Relaxed);
            true
        }
        None => false,
    }
}

pub fn sessions_json() -> Vec<serde_json::Value> {
    SESSIONS
        .lock()
        .unwrap()
        .iter()
        .map(|s| {
            let step = LADDER[s.step.load(Ordering::Relaxed).min(LADDER.len() - 1)];
            let est = s.estimate_kbps.load(Ordering::Relaxed);
            serde_json::json!({
                "id": s.id, "client": s.client, "camera": s.camera, "connected": s.connected.load(Ordering::Relaxed),
                "seconds": s.started.elapsed().as_secs(), "want_lines": s.want.load(Ordering::Relaxed),
                "step": format!("{}p", step.height), "step_kbps": step.kbps,
                "estimate_kbps": if est == u32::MAX { serde_json::Value::Null } else { est.into() },
                "sent_kbps": s.sent_kbps.load(Ordering::Relaxed), "loss_percent": s.loss_permille.load(Ordering::Relaxed) as f64 / 10.0,
                "rtt_ms": s.rtt_ms.load(Ordering::Relaxed), "nacks": s.nacks.load(Ordering::Relaxed), "keyframe_requests": s.plis.load(Ordering::Relaxed),
                "frames": s.frames.load(Ordering::Relaxed), "step_changes": s.switches.load(Ordering::Relaxed),
            })
        })
        .collect()
}

/// The step to start with for a page that needs `want` lines
pub fn first_step(want: u32) -> usize {
    size_step(want).max(network_step(START_KBPS, 0))
}

/// Answer a browser's offer and start sending to it. `first` is the camera at its first step, already
/// ready (its init segment known); everything is released when the browser goes away. `gated`: the
/// player camera of this PC, which stops when the lobby turns it off. Returns (answer SDP, session id).
pub async fn answer(source: Source, first: Sub, want: u32, offer: &str, gated: bool, client: String) -> Result<(String, u64), String> {
    let fail = |source: &Source, first: &Sub, e: String| {
        source.video.release(&first.cam, &first.viewer);
        Err(e)
    };
    install_crypto();
    let offer = match SdpOffer::from_sdp_string(offer) {
        Ok(o) => o,
        Err(e) => return fail(&source, &first, format!("Not a WebRTC offer: {}", e)),
    };
    let mut rtc = RtcConfig::new()
        .set_ice_lite(true)
        .clear_codecs()
        .enable_h264(true)
        .enable_bwe(Some(Bitrate::kbps(START_KBPS as u64)))
        .set_stats_interval(Some(Duration::from_secs(2)))
        .build(Instant::now());
    let mut sockets = Vec::new();
    for ip in local_ips() {
        let Ok(sock) = UdpSocket::bind(SocketAddr::new(ip, 0)).await else { continue };
        let Ok(addr) = sock.local_addr() else { continue };
        if let Ok(c) = Candidate::host(addr, "udp") {
            if rtc.add_local_candidate(c).is_some() {
                sockets.push(Arc::new(sock));
            }
        }
    }
    if sockets.is_empty() {
        return fail(&source, &first, "No network address for WebRTC".into());
    }
    let answer = match rtc.sdp_api().accept_offer(offer) {
        Ok(a) => a,
        Err(e) => return fail(&source, &first, format!("WebRTC offer not accepted: {}", e)),
    };
    let info = Arc::new(SessionInfo {
        id: NEXT_ID.fetch_add(1, Ordering::Relaxed),
        client,
        camera: source.cam_id.clone(),
        started: Instant::now(),
        want: AtomicU32::new(want.max(1)),
        step: AtomicUsize::new(first.step),
        estimate_kbps: AtomicU32::new(START_KBPS),
        sent_kbps: AtomicU32::new(0),
        loss_permille: AtomicU32::new(0),
        rtt_ms: AtomicU32::new(0),
        nacks: AtomicU64::new(0),
        plis: AtomicU64::new(0),
        frames: AtomicU64::new(0),
        switches: AtomicU32::new(0),
        connected: AtomicBool::new(false),
    });
    SESSIONS.lock().unwrap().push(Arc::clone(&info));
    let id = info.id;
    tokio::spawn(run(rtc, sockets, source, first, info, gated));
    Ok((answer.to_sdp_string(), id))
}

/// Next fragment of an optional (pending) subscription; never ready without one
async fn recv_opt(sub: &mut Option<Sub>) -> Option<Option<Arc<Vec<u8>>>> {
    match sub {
        Some(s) => s.viewer.rx.recv().await,
        None => std::future::pending().await,
    }
}

async fn run(mut rtc: Rtc, sockets: Vec<Arc<UdpSocket>>, source: Source, first: Sub, info: Arc<SessionInfo>, gated: bool) {
    // Every socket reads into one queue: (datagram, from, to)
    let (tx, mut rx) = mpsc::channel::<(Vec<u8>, SocketAddr, SocketAddr)>(512);
    let readers: Vec<_> = sockets
        .iter()
        .map(|s| {
            let (s, tx) = (Arc::clone(s), tx.clone());
            tokio::spawn(async move {
                let Ok(local) = s.local_addr() else { return };
                let mut buf = vec![0u8; 2000];
                loop {
                    match s.recv_from(&mut buf).await {
                        Ok((n, from)) => {
                            if tx.send((buf[..n].to_vec(), from, local)).await.is_err() {
                                return;
                            }
                        }
                        // Windows reports an unreachable earlier destination on the next read
                        Err(e) if e.kind() == std::io::ErrorKind::ConnectionReset => continue,
                        Err(_) => return,
                    }
                }
            })
        })
        .collect();
    drop(tx);

    let name = format!("{} → {}", source.cam_id, info.client);
    let start = Instant::now();
    let mut last_heard = start;
    let mut connected_at: Option<Instant> = None;
    let mut feedback = false;
    let mut mid: Option<Mid> = None;
    let mut pt: Option<Pt> = None;
    let mut cur = first;
    let mut pending: Option<Sub> = None;
    let mut wish: Option<(usize, Instant)> = None;
    // Network back-off: how long the network must allow a better step, when the step last went up,
    // and since when the network has allowed each step without a break
    let mut up_hold = UP_HOLD;
    let mut went_up: Option<Instant> = None;
    let mut net_ok: [Option<Instant>; LADDER.len()] = [None; LADDER.len()];
    let mut failed: Option<(usize, Instant)> = None;
    let mut bwe_conf: Option<(usize, usize)> = None;
    let mut last_bytes: Option<(u64, Instant)> = None;
    // Sending starts at a keyframe: before it the picture could not be decoded
    let mut need_key = true;
    let mut tick = tokio::time::interval(Duration::from_millis(250));
    let reason = 'session: loop {
        // Everything str0m wants to do now: packets to send, events; then when it wants to run again
        let deadline = loop {
            match rtc.poll_output() {
                Ok(Output::Timeout(t)) => break t,
                Ok(Output::Transmit(t)) => {
                    if let Some(s) = sockets.iter().find(|s| s.local_addr().ok() == Some(t.source)) {
                        // A full send buffer drops the packet; a lost packet is asked for again (NACK)
                        let _ = s.try_send_to(&t.contents, t.destination);
                    }
                }
                Ok(Output::Event(e)) => match e {
                    Event::Connected => {
                        connected_at = Some(Instant::now());
                        info.connected.store(true, Ordering::Relaxed);
                        info!("Studio WebRTC {}: connected ({}p)", name, LADDER[cur.step].height);
                    }
                    Event::MediaAdded(m) => mid = Some(m.mid),
                    Event::IceConnectionStateChange(IceConnectionState::Disconnected) => break 'session "disconnected",
                    Event::EgressBitrateEstimate(BweKind::Twcc { estimate, .. }) | Event::EgressBitrateEstimate(BweKind::Remb { estimate, .. }) => {
                        feedback = true;
                        info.estimate_kbps.store((estimate.as_f64() / 1000.0) as u32, Ordering::Relaxed);
                    }
                    Event::KeyframeRequest(_) => {
                        info.plis.fetch_add(1, Ordering::Relaxed);
                    }
                    Event::MediaEgressStats(st) => {
                        let now = Instant::now();
                        if let Some((b, t)) = last_bytes {
                            let secs = (now - t).as_secs_f64();
                            if secs > 0.0 && st.bytes >= b {
                                info.sent_kbps.store(((st.bytes - b) as f64 * 8.0 / secs / 1000.0) as u32, Ordering::Relaxed);
                            }
                        }
                        last_bytes = Some((st.bytes, now));
                        if let Some(l) = st.loss {
                            info.loss_permille.store((l * 1000.0) as u32, Ordering::Relaxed);
                        }
                        if let Some(r) = st.rtt {
                            info.rtt_ms.store(r.as_millis() as u32, Ordering::Relaxed);
                        }
                        info.nacks.store(st.nacks, Ordering::Relaxed);
                    }
                    _ => {}
                },
                Err(e) => {
                    warn!("Studio WebRTC {}: {}", name, e);
                    break 'session "error";
                }
            }
        };
        if !rtc.is_alive() {
            break 'session "closed";
        }
        let wait = deadline.saturating_duration_since(Instant::now());
        tokio::select! {
            _ = tokio::time::sleep(wait) => {
                let _ = rtc.handle_input(Input::Timeout(Instant::now()));
            }
            got = rx.recv() => {
                let Some((data, from, to)) = got else { break 'session "socket closed" };
                last_heard = Instant::now();
                if let Ok(r) = Receive::new(Protocol::Udp, from, to, &data) {
                    let _ = rtc.handle_input(Input::Receive(Instant::now(), r));
                }
            }
            _ = tick.tick() => {
                // Which step now: the network and the picture's size on screen decide
                let Some(since) = connected_at else { continue };
                if !feedback && since.elapsed() > NO_FEEDBACK {
                    // No transport feedback from this browser: no limit from the network
                    info.estimate_kbps.store(u32::MAX, Ordering::Relaxed);
                    feedback = true;
                }
                let size = size_step(info.want.load(Ordering::Relaxed));
                let mut net = network_step(info.estimate_kbps.load(Ordering::Relaxed), cur.step);
                if since.elapsed() < SETTLE {
                    net = net.min(cur.step);
                }
                for (i, ok) in net_ok.iter_mut().enumerate() {
                    if net <= i {
                        ok.get_or_insert_with(Instant::now);
                    } else {
                        *ok = None;
                    }
                }
                let mut target = size.max(net);
                if source.render {
                    // Autodarts' dart detection comes first (studio_guard.rs)
                    target = target.max(crate::studio_guard::min_step());
                }
                if let Some((step, at)) = failed {
                    if step == target && at.elapsed() < FAILED_COOLDOWN {
                        target = cur.step;
                    }
                }
                let goal = pending.as_ref().map_or(cur.step, |p| p.step);
                if went_up.is_some_and(|t| t.elapsed() > STEP_SETTLED) {
                    up_hold = UP_HOLD;
                    went_up = None;
                }
                if target == goal {
                    wish = None;
                } else {
                    // Up: once the network has allowed the step for a while (a bigger picture on a steady
                    // network: at once). Down: soon for the network, after a while for a smaller picture.
                    let ready = if target < goal {
                        net_ok[target].is_some_and(|t| t.elapsed() >= up_hold)
                    } else {
                        let hold = if net > goal { DOWN_HOLD_NETWORK } else { DOWN_HOLD_SIZE };
                        let since = match wish {
                            Some((t, at)) if t == target => at,
                            _ => {
                                wish = Some((target, Instant::now()));
                                Instant::now()
                            }
                        };
                        since.elapsed() >= hold
                    };
                    if ready {
                        wish = None;
                        if let Some(p) = pending.take() {
                            source.video.release(&p.cam, &p.viewer);
                        }
                        if target < goal {
                            went_up = Some(Instant::now());
                        } else if net > goal && went_up.is_some_and(|t| t.elapsed() < STEP_SETTLED) {
                            // The network took back a step it gave shortly before: wait longer next time
                            up_hold = (up_hold * 2).min(UP_HOLD_MAX);
                        }
                        if target != cur.step {
                            let cam = source.open(target);
                            let viewer = cam.add_viewer();
                            pending = Some(Sub { cam, viewer, step: target, params: Vec::new() });
                        }
                    }
                }
                // Keep probing well above the top step, so the estimate knows the network even while a
                // small step is sent (idle screen; a probe ends a little below its goal, so a goal of
                // exactly the top step's need would never reach it); while a sharper step is wanted, pad
                // up to the next one
                if bwe_conf != Some((cur.step, size)) {
                    bwe_conf = Some((cur.step, size));
                    let min = if size < cur.step { LADDER[cur.step - 1].kbps } else { 0 };
                    rtc.bwe().set_bitrate(Bitrate::kbps(min as u64), Bitrate::kbps(PROBE_GOAL_KBPS as u64));
                }
            }
            frag = recv_opt(&mut pending) => {
                // The new step's first fragment is a keyframe (the encoder starts viewers at one): switch
                match frag {
                    Some(Some(f)) => {
                        let mut p = pending.take().unwrap();
                        p.params = p.cam.init_codec().0.map(|i| parameter_sets(&i)).unwrap_or_default();
                        let old = std::mem::replace(&mut cur, p);
                        source.video.release(&old.cam, &old.viewer);
                        info.step.store(cur.step, Ordering::Relaxed);
                        info.switches.fetch_add(1, Ordering::Relaxed);
                        info!("Studio WebRTC {}: {}p → {}p", name, LADDER[old.step].height, LADDER[cur.step].height);
                        need_key = true;
                        if let Err(why) = send(&mut rtc, mid, &mut pt, &cur, &f, &mut need_key, start, &info) {
                            break 'session why;
                        }
                    }
                    _ => {
                        let p = pending.take().unwrap();
                        warn!("Studio WebRTC {}: the {}p encoder did not start", name, LADDER[p.step].height);
                        failed = Some((p.step, Instant::now()));
                        source.video.release(&p.cam, &p.viewer);
                    }
                }
            }
            frag = cur.viewer.rx.recv() => {
                let Some(Some(f)) = frag else { break 'session "camera stopped" };
                if connected_at.is_none() {
                    continue;
                }
                if let Err(why) = send(&mut rtc, mid, &mut pt, &cur, &f, &mut need_key, start, &info) {
                    break 'session why;
                }
            }
        }
        if connected_at.is_none() && start.elapsed() > CONNECT_TIMEOUT {
            break 'session "no connection";
        }
        if last_heard.elapsed() > PEER_SILENT {
            break 'session "the browser went silent";
        }
        if gated && !crate::player_camera::is_on() {
            break 'session "player camera off";
        }
    };
    info!(
        "Studio WebRTC {}: ended ({}, {} frames, {} step changes)",
        name,
        reason,
        info.frames.load(Ordering::Relaxed),
        info.switches.load(Ordering::Relaxed)
    );
    SESSIONS.lock().unwrap().retain(|s| s.id != info.id);
    rtc.disconnect();
    readers.iter().for_each(|r| r.abort());
    if let Some(p) = pending.take() {
        source.video.release(&p.cam, &p.viewer);
    }
    source.video.release(&cur.cam, &cur.viewer);
}

/// Send one frame of the current step; Err ends the session
#[allow(clippy::too_many_arguments)]
fn send(rtc: &mut Rtc, mid: Option<Mid>, pt: &mut Option<Pt>, cur: &Sub, frag: &[u8], need_key: &mut bool, start: Instant, info: &SessionInfo) -> Result<(), &'static str> {
    let Some((mut frame, key)) = annex_b(frag) else { return Ok(()) };
    if *need_key && !key {
        return Ok(());
    }
    let Some(m) = mid else { return Ok(()) };
    let Some(writer) = rtc.writer(m) else { return Ok(()) };
    if pt.is_none() {
        *pt = pick_pt(writer.payload_params());
    }
    let Some(p) = *pt else { return Err("the browser offers no H.264") };
    if key && !cur.params.is_empty() {
        let mut with = cur.params.clone();
        with.append(&mut frame);
        frame = with;
    }
    let now = Instant::now();
    let rtp_time = MediaTime::new((now - start).as_micros() as u64 * 9 / 100, Frequency::NINETY_KHZ);
    match writer.write(p, now, rtp_time, frame) {
        Ok(()) => {
            *need_key = false;
            info.frames.fetch_add(1, Ordering::Relaxed);
        }
        Err(e) => {
            warn!("Studio WebRTC {}: {}", info.camera, e);
            *need_key = true;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn annex_b_from_fragment() {
        // stamp box, moof, mdat with an IDR slice (type 5) and a non-IDR slice (type 1)
        let mut frag = vec![0, 0, 0, 8, b'a', b'g', b't', b's'];
        frag.extend([0, 0, 0, 8, b'm', b'o', b'o', b'f']);
        let mdat_body = [0u8, 0, 0, 2, 0x65, 0xaa, 0, 0, 0, 1, 0x41];
        frag.extend(((8 + mdat_body.len()) as u32).to_be_bytes());
        frag.extend(b"mdat");
        frag.extend(mdat_body);
        let (out, key) = annex_b(&frag).unwrap();
        assert!(key);
        assert_eq!(out, vec![0, 0, 0, 1, 0x65, 0xaa, 0, 0, 0, 1, 0x41]);
    }

    #[test]
    fn steps_from_size_and_network() {
        assert_eq!(size_step(2000), 0);
        assert_eq!(size_step(1080), 0);
        assert_eq!(size_step(700), 1);
        assert_eq!(size_step(225), 3);
        assert_eq!(network_step(100_000, 3), 0);
        assert_eq!(network_step(500, 0), 3);
        // From 720p: up at the full 1080p bitrate, not below it
        assert_eq!(network_step(4900, 1), 1);
        assert_eq!(network_step(5000, 1), 0);
        // At 1080p: kept down to 90 % of its bitrate, then down to what fits
        assert_eq!(network_step(4600, 0), 0);
        assert_eq!(network_step(3000, 0), 1);
        assert_eq!(network_step(1500, 0), 2);
        assert_eq!(first_step(1080), 1);
    }

    #[test]
    fn sps_pps_from_avcc() {
        let mut init = b"....avcC".to_vec();
        init.extend([1, 0x64, 0, 0x28, 0xff, 0xe1, 0, 2, 0x67, 0x64, 1, 0, 1, 0x68]);
        assert_eq!(parameter_sets(&init), vec![0, 0, 0, 1, 0x67, 0x64, 0, 0, 0, 1, 0x68]);
    }
}
