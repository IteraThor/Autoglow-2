//! Studio as one finished video: this PC draws the Studio output itself and sends it to a TV as a single
//! H.264 video over WebRTC (studio_webrtc.rs), for TVs too weak to draw the page (/studio/tv).
//!
//! A hidden desktop without a screen: weston with its PipeWire backend runs Chromium in kiosk mode on
//! /studio/live?render=1. Per quality step (LADDER) a GStreamer pipeline takes weston's frames as GPU
//! buffers, scales and converts them on the GPU (GL) and encodes them with VAAPI (the full encoder: the
//! low-power one of Intel HD 630 only knows a fixed quality, no bitrate); only the finished NV12
//! picture is read back (a copy through the CPU of weston's RGB buffer cost twice as much). The desktop
//! starts with the first TV and stops a while after the last one.
//! Needs (Fedora): weston, chromium, gstreamer1-plugins-bad-free (va), pipewire-gstreamer, pipewire-utils.

use crate::studio_video::{is_keyframe, stamp_box, H264Camera, LADDER};
use log::{info, warn};
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

/// weston's Wayland socket and its PipeWire output
const SOCKET: &str = "autoglow-studio-render";
const WESTON_OUT: &str = "weston.pipewire:output_1";
const WIDTH: u32 = 1920;
const HEIGHT: u32 = 1080;
/// Keyframe every second: a TV that joins waits at most this long, and HLS cuts 1 s segments (the page
/// sends 30 frames a second)
const GOP: u32 = 30;
/// The desktop stays this long after its last encoder (a TV reloading the page does not restart it)
const STOP_AFTER: Duration = Duration::from_secs(30);
const START_TIMEOUT: Duration = Duration::from_secs(15);

pub(crate) fn chromium() -> Option<&'static str> {
    ["chromium-browser", "chromium", "google-chrome-stable", "google-chrome"].into_iter().find(|b| which(b))
}

pub(crate) fn which(bin: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|p| std::env::split_paths(&p).any(|d| d.join(bin).is_file()))
}

/// Whether this PC has everything for it (checked once; blocking)
pub fn available() -> bool {
    static OK: OnceLock<bool> = OnceLock::new();
    *OK.get_or_init(|| {
        if !cfg!(target_os = "linux") || !which("weston") || !which("gst-launch-1.0") || !which("pw-link") || chromium().is_none() {
            return false;
        }
        ["pipewiresrc", "glupload", "glcolorconvert", "vah264enc", "h264parse"].iter().all(|e| {
            std::process::Command::new("gst-inspect-1.0").arg(e).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success())
        })
    })
}

pub(crate) fn port() -> u16 {
    std::env::var("AUTOGLOW_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8080)
}

/// Children stop with AutoGlow, even when it is killed (Linux; the render only runs there)
#[cfg(target_os = "linux")]
pub(crate) fn die_with_parent(cmd: &mut Command) -> &mut Command {
    // SAFETY: prctl is async-signal-safe; nothing else runs between fork and exec
    unsafe {
        cmd.pre_exec(|| {
            libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM);
            Ok(())
        })
    }
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn die_with_parent(cmd: &mut Command) -> &mut Command {
    cmd
}

// --- The hidden desktop, shared by the encoders of all steps -------------------------------------------
struct Desktop {
    weston: Child,
    _browser: Child,
}

struct Shared {
    desktop: Option<Desktop>,
    users: usize,
    gen: u64,
}

static SHARED: Mutex<Shared> = Mutex::const_new(Shared { desktop: None, users: 0, gen: 0 });
/// Whether the hidden desktop runs now (studio_guard.rs watches the PC only then)
static DRAWING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn drawing() -> bool {
    DRAWING.load(std::sync::atomic::Ordering::Relaxed)
}

/// One encoder's hold on the desktop; dropping it lets the desktop stop after STOP_AFTER
pub struct DesktopUse;

impl Drop for DesktopUse {
    fn drop(&mut self) {
        tokio::spawn(async {
            let gen = {
                let mut s = SHARED.lock().await;
                s.users = s.users.saturating_sub(1);
                if s.users > 0 {
                    return;
                }
                s.gen
            };
            tokio::time::sleep(STOP_AFTER).await;
            let mut s = SHARED.lock().await;
            if s.users == 0 && s.gen == gen && s.desktop.take().is_some() {
                DRAWING.store(false, std::sync::atomic::Ordering::Relaxed);
                info!("Studio video: hidden desktop stopped");
            }
        });
    }
}

async fn ports(dir: &str) -> String {
    Command::new("pw-link").arg(dir).output().await.map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default()
}

async fn acquire() -> Result<DesktopUse, String> {
    let mut s = SHARED.lock().await;
    s.users += 1;
    s.gen += 1;
    let use_ = DesktopUse;
    let alive = match s.desktop.as_mut() {
        Some(d) => matches!(d.weston.try_wait(), Ok(None)),
        None => false,
    };
    if alive {
        return Ok(use_);
    }
    s.desktop = None;
    let weston = die_with_parent(
        Command::new("weston")
            .args(["--backend=pipewire", "--renderer=gl", "--shell=kiosk", "--idle-time=0"])
            .arg(format!("--width={}", WIDTH))
            .arg(format!("--height={}", HEIGHT))
            .arg(format!("--socket={}", SOCKET))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true),
    )
    .spawn()
    .map_err(|e| format!("weston not started: {}", e))?;
    let started = tokio::time::Instant::now();
    while !ports("-o").await.contains(WESTON_OUT) {
        if started.elapsed() > START_TIMEOUT {
            return Err("weston has no PipeWire output".into());
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let profile = std::env::var_os("HOME").map(std::path::PathBuf::from).unwrap_or_default().join(".cache/autoglow/studio-render");
    no_translate_offer(&profile);
    let url = format!("http://127.0.0.1:{}/studio/live?render=1&lite=0", port());
    let browser = die_with_parent(
        Command::new(chromium().ok_or("No Chromium")?)
            .env("WAYLAND_DISPLAY", SOCKET)
            .env_remove("DISPLAY")
            .args(["--ozone-platform=wayland", "--kiosk", "--no-first-run", "--no-default-browser-check", "--noerrdialogs", "--password-store=basic"])
            .args(["--disable-features=Translate,MediaRouter", "--disable-session-crashed-bubble", "--autoplay-policy=no-user-gesture-required"])
            .arg(format!("--window-size={},{}", WIDTH, HEIGHT))
            .arg(format!("--user-data-dir={}", profile.display()))
            .arg(url)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true),
    )
    .spawn()
    .map_err(|e| format!("Chromium not started: {}", e))?;
    info!("Studio video: hidden desktop started ({}x{})", WIDTH, HEIGHT);
    s.desktop = Some(Desktop { weston, _browser: browser });
    DRAWING.store(true, std::sync::atomic::Ordering::Relaxed);
    Ok(use_)
}

/// Chromium offers to translate the page (an English page on a German PC) with a bubble over the
/// picture; the switch for it lives in the profile's preferences
pub(crate) fn no_translate_offer(profile: &std::path::Path) {
    let path = profile.join("Default").join("Preferences");
    let mut prefs: serde_json::Value = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_else(|| serde_json::json!({}));
    if prefs.pointer("/translate/enabled") == Some(&serde_json::Value::Bool(false)) {
        return;
    }
    if !prefs.is_object() {
        prefs = serde_json::json!({});
    }
    prefs["translate"] = serde_json::json!({"enabled": false});
    let _ = std::fs::create_dir_all(path.parent().unwrap());
    let _ = std::fs::write(&path, prefs.to_string());
}

// --- One step's encoder ---------------------------------------------------------------------------------

/// The GStreamer pipeline of one step: weston's GPU buffers, scaled and converted on the GPU, VAAPI H.264
/// as a byte stream with an access unit delimiter in front of every frame
fn pipeline(client: &str, step: usize) -> Vec<String> {
    let st = LADDER[step];
    let h = st.height.min(HEIGHT);
    let w = (h * WIDTH / HEIGHT + 1) & !1;
    format!(
        "-q pipewiresrc autoconnect=false client-name={client} \
         ! video/x-raw(memory:DMABuf),format=DMA_DRM,drm-format=XR24 ! glupload ! glcolorscale \
         ! video/x-raw(memory:GLMemory),format=RGBA,width={w},height={h} ! glcolorconvert \
         ! video/x-raw(memory:GLMemory),format=NV12 ! gldownload ! video/x-raw,format=NV12 \
         ! vah264enc rate-control=cbr bitrate={kbps} cpb-size={cpb} key-int-max={GOP} b-frames=0 aud=true \
         ! h264parse config-interval=-1 ! video/x-h264,stream-format=byte-stream,alignment=au ! fdsink fd=1",
        kbps = st.kbps,
        cpb = st.kbps / 2
    )
    .split_whitespace()
    .map(str::to_string)
    .collect()
}

/// Where each access unit delimiter (NAL type 9) starts in an H.264 byte stream
fn unit_starts(b: &[u8]) -> Vec<usize> {
    let mut out = Vec::new();
    let mut i = 0;
    while i + 3 < b.len() {
        if b[i] == 0 && b[i + 1] == 0 && b[i + 2] == 1 {
            if b[i + 3] & 0x1f == 9 {
                out.push(if i > 0 && b[i - 1] == 0 { i - 1 } else { i });
            }
            i += 3;
        } else {
            i += 1;
        }
    }
    out
}

/// One access unit (Annex B) as a fragment like studio_video.rs makes them (stamp box, moof, mdat with
/// length-prefixed NAL units), so studio_webrtc.rs sends it like a camera frame; and whether it is a keyframe
fn fragment(unit: &[u8]) -> (Vec<u8>, bool) {
    let mut mdat = Vec::with_capacity(unit.len() + 16);
    let mut nals: Vec<(usize, usize)> = Vec::new();
    let mut i = 0;
    let mut start: Option<usize> = None;
    while i + 2 < unit.len() {
        if unit[i] == 0 && unit[i + 1] == 0 && unit[i + 2] == 1 {
            if let Some(s) = start {
                let mut end = i;
                while end > s && unit[end - 1] == 0 {
                    end -= 1;
                }
                nals.push((s, end));
            }
            start = Some(i + 3);
            i += 3;
        } else {
            i += 1;
        }
    }
    if let Some(s) = start {
        nals.push((s, unit.len()));
    }
    for (s, e) in nals {
        // No delimiter: WebRTC frames are whole units already
        if e <= s || unit[s] & 0x1f == 9 {
            continue;
        }
        mdat.extend(((e - s) as u32).to_be_bytes());
        mdat.extend(&unit[s..e]);
    }
    let key = is_keyframe(&mdat);
    let mut frag = stamp_box(0);
    frag.extend([0, 0, 0, 8, b'm', b'o', b'o', b'f']);
    frag.extend(((mdat.len() + 8) as u32).to_be_bytes());
    frag.extend(b"mdat");
    frag.extend(mdat);
    (frag, key)
}

/// Run one step's encoder for `cam` until it stops (Err says why)
pub async fn encode(cam: &H264Camera, step: usize) -> Result<(), String> {
    let _desktop = acquire().await?;
    let client = format!("autoglow-render-{}p", LADDER[step].height);
    let mut child = die_with_parent(
        Command::new("gst-launch-1.0")
            .args(pipeline(&client, step))
            .env("GST_GL_PLATFORM", "egl")
            .env("GST_GL_WINDOW", "surfaceless")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true),
    )
    .spawn()
    .map_err(|e| format!("GStreamer not started: {}", e))?;
    let mut out = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let errors = tokio::spawn(async move {
        let mut last = String::new();
        let mut lines = tokio::io::BufReader::new(stderr).lines();
        while let Ok(Some(l)) = lines.next_line().await {
            if !l.trim().is_empty() {
                last = l.trim().to_string();
            }
        }
        last
    });
    // WirePlumber does not connect a capture to another program's output by itself: link by hand
    let input = format!("{}:input_1", client);
    let started = tokio::time::Instant::now();
    loop {
        if ports("-i").await.contains(&input) {
            let ok = Command::new("pw-link").args([WESTON_OUT, &input]).status().await.is_ok_and(|s| s.success());
            if ok {
                break;
            }
        }
        if started.elapsed() > START_TIMEOUT || !matches!(child.try_wait(), Ok(None)) {
            let _ = child.kill().await;
            let e = errors.await.unwrap_or_default();
            return Err(if e.is_empty() { "The video capture did not start".into() } else { e });
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    info!("Studio video: {}p encoder running", LADDER[step].height);
    let mut buf: Vec<u8> = Vec::with_capacity(1 << 20);
    let mut chunk = vec![0u8; 256 * 1024];
    let mut ready = false;
    loop {
        let n = match out.read(&mut chunk).await {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        buf.extend_from_slice(&chunk[..n]);
        // Every unit but the last is complete (the next one's delimiter follows it)
        let starts = unit_starts(&buf);
        if starts.len() < 2 {
            continue;
        }
        for w in starts.windows(2) {
            let (frag, key) = fragment(&buf[w[0]..w[1]]);
            if !ready && key {
                ready = true;
                cam.set_ready(Vec::new(), "avc1.640028".into());
            }
            if ready {
                cam.publish(frag, key);
            }
        }
        buf.drain(..*starts.last().unwrap());
    }
    let _ = child.kill().await;
    let e = errors.await.unwrap_or_default();
    warn!("Studio video: {}p encoder stopped{}", LADDER[step].height, if e.is_empty() { String::new() } else { format!(": {}", e) });
    Err(if e.is_empty() { "The video encoder stopped".into() } else { e })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn units_and_fragments() {
        // AUD, SPS, IDR slice | AUD, non-IDR slice | AUD (start of an unfinished unit)
        let stream = [
            0, 0, 0, 1, 0x09, 0xf0, 0, 0, 0, 1, 0x67, 0x64, 0, 0, 1, 0x65, 0xaa, //
            0, 0, 0, 1, 0x09, 0xf0, 0, 0, 1, 0x41, 0xbb, //
            0, 0, 0, 1, 0x09,
        ];
        let starts = unit_starts(&stream);
        assert_eq!(starts, vec![0, 17, 28]);
        let (frag, key) = fragment(&stream[0..17]);
        assert!(key);
        let (frames, k) = crate::studio_webrtc::annex_b(&frag).unwrap();
        assert!(k);
        assert_eq!(frames, vec![0, 0, 0, 1, 0x67, 0x64, 0, 0, 0, 1, 0x65, 0xaa]);
        let (frag, key) = fragment(&stream[17..28]);
        assert!(!key);
        assert_eq!(crate::studio_webrtc::annex_b(&frag).unwrap().0, vec![0, 0, 0, 1, 0x41, 0xbb]);
    }

    #[test]
    fn step_sizes() {
        assert!(pipeline("x", 0).iter().any(|a| a.contains("width=1920,height=1080")));
        assert!(pipeline("x", 1).iter().any(|a| a.contains("width=1280,height=720")));
        assert!(pipeline("x", 2).iter().any(|a| a.contains("width=960,height=540")));
        assert!(pipeline("x", 3).iter().any(|a| a.contains("width=640,height=360")));
    }
}
