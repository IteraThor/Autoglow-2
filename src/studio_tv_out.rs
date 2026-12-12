//! The finished video (studio_render.rs) for screens without WebRTC (/studio/tv picks the way):
//! - HLS with MPEG-TS segments for a TV's or phone's own video player (iOS, Safari, most smart TVs),
//! - the same as fMP4 segments for pages that feed them to Media Source Extensions (old Chrome TVs),
//! - still pictures (JPEG, a few a second) for browsers that have neither.
//!
//! ffmpeg only repackages the render's H.264 (HLS) or decodes its 540p step (pictures). Each output starts
//! with its first request and stops IDLE_STOP after the last one.

use crate::studio_video::{VideoHub, LADDER};
use log::{info, warn};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt};
use tokio::sync::Notify;

/// An output nobody asked for this long stops
const IDLE_STOP: Duration = Duration::from_secs(20);
/// The render needs a few seconds to start Chromium and draw the page
const START_TIMEOUT: Duration = Duration::from_secs(30);
/// Still pictures: how many a second, and from which step
const STILL_FPS: u32 = 5;
const STILL_HEIGHT: u32 = 540;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Hls,
    Still,
}

pub struct Out {
    kind: Kind,
    step: usize,
    dir: PathBuf,
    used: Mutex<Instant>,
    /// Still pictures: the newest one and its number
    latest: Mutex<(u64, Option<Arc<Vec<u8>>>)>,
    fresh: Notify,
    error: Mutex<String>,
}

static OUTS: Mutex<Vec<Arc<Out>>> = Mutex::new(Vec::new());

/// The step of the ladder with exactly this picture height
pub fn step_of(height: u32) -> Option<usize> {
    LADDER.iter().position(|s| s.height == height)
}

/// The output of this kind and step, started when it is not running; counts as a request
pub fn get(video: &Arc<VideoHub>, kind: Kind, step: usize) -> Arc<Out> {
    let mut list = OUTS.lock().unwrap();
    if let Some(o) = list.iter().find(|o| o.kind == kind && o.step == step) {
        *o.used.lock().unwrap() = Instant::now();
        return Arc::clone(o);
    }
    let dir = std::env::temp_dir().join(format!("autoglow-tv-{}", std::process::id())).join(format!("{}p", LADDER[step].height));
    let out = Arc::new(Out {
        kind,
        step,
        dir,
        used: Mutex::new(Instant::now()),
        latest: Mutex::new((0, None)),
        fresh: Notify::new(),
        error: Mutex::new(String::new()),
    });
    list.push(Arc::clone(&out));
    tokio::spawn(run(Arc::clone(&out), Arc::clone(video)));
    out
}

/// The still-picture output (its fixed step)
pub fn still(video: &Arc<VideoHub>) -> Arc<Out> {
    get(video, Kind::Still, step_of(STILL_HEIGHT).unwrap_or(LADDER.len() - 1))
}

impl Out {
    pub fn error(&self) -> String {
        self.error.lock().unwrap().clone()
    }

    fn running(&self) -> bool {
        OUTS.lock().unwrap().iter().any(|o| std::ptr::eq(o.as_ref(), self))
    }

    /// The next still picture after the one current now (the first one: up to START_TIMEOUT)
    pub async fn next_picture(&self) -> Option<Arc<Vec<u8>>> {
        let (seq, have) = {
            let l = self.latest.lock().unwrap();
            (l.0, l.1.is_some())
        };
        let wait = if have { Duration::from_secs(3) } else { START_TIMEOUT };
        let until = tokio::time::Instant::now() + wait;
        loop {
            let notified = self.fresh.notified();
            {
                let l = self.latest.lock().unwrap();
                if l.0 > seq || (!have && l.1.is_some()) {
                    return l.1.clone();
                }
            }
            if !self.running() || tokio::time::timeout_at(until, notified).await.is_err() {
                return self.latest.lock().unwrap().1.clone();
            }
        }
    }

    /// One HLS file (playlist, init segment or segment). A playlist is waited for until it lists at
    /// least two segments, so a player starts with something to play
    pub async fn hls_file(&self, name: &str) -> Option<Vec<u8>> {
        if name.is_empty() || name.len() > 40 || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.') || name.starts_with('.') {
            return None;
        }
        let path = self.dir.join(name);
        if !name.ends_with(".m3u8") {
            return tokio::fs::read(&path).await.ok();
        }
        let until = Instant::now() + START_TIMEOUT;
        loop {
            if let Ok(b) = tokio::fs::read(&path).await {
                let segments = b.split(|c| *c == b'\n').filter(|l| !l.is_empty() && l[0] != b'#').count();
                if segments >= 2 {
                    return Some(b);
                }
            }
            if Instant::now() > until || !self.running() {
                return None;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }
}

fn ffmpeg_args(out: &Out) -> Vec<String> {
    let mut a: Vec<String> = "-hide_banner -loglevel error -use_wallclock_as_timestamps 1 -f h264 -i pipe:0".split(' ').map(str::to_string).collect();
    let d = out.dir.display();
    match out.kind {
        Kind::Hls => {
            // One input, two playlists: MPEG-TS for the TVs' own players, fMP4 for Media Source Extensions
            let common = "-map 0:v -c copy -f hls -hls_time 1 -hls_list_size 6 -hls_delete_threshold 4 -hls_flags delete_segments+independent_segments+omit_endlist";
            a.extend(common.split(' ').map(str::to_string));
            a.extend(["-hls_segment_filename".into(), format!("{}/ts_%d.ts", d), format!("{}/ts.m3u8", d)]);
            a.extend(common.split(' ').map(str::to_string));
            a.extend(["-hls_segment_type".into(), "fmp4".into(), "-hls_fmp4_init_filename".into(), "init.mp4".into()]);
            a.extend(["-hls_segment_filename".into(), format!("{}/mp4_%d.m4s", d), format!("{}/mp4.m3u8", d)]);
        }
        Kind::Still => {
            a.extend(["-vf".into(), format!("fps={}", STILL_FPS), "-c:v".into(), "mjpeg".into(), "-q:v".into(), "6".into(), "-f".into(), "mjpeg".into(), "pipe:1".into()]);
        }
    }
    a
}

/// Complete JPEGs at the start of `buf` (start and end marker), removed from it
fn take_jpegs(buf: &mut Vec<u8>) -> Vec<Vec<u8>> {
    let mut out = Vec::new();
    loop {
        let Some(start) = buf.windows(2).position(|w| w == [0xff, 0xd8]) else {
            buf.clear();
            return out;
        };
        let Some(end) = buf[start + 2..].windows(2).position(|w| w == [0xff, 0xd9]) else {
            buf.drain(..start);
            return out;
        };
        let end = start + 2 + end + 2;
        out.push(buf[start..end].to_vec());
        buf.drain(..end);
    }
}

async fn run(out: Arc<Out>, video: Arc<VideoHub>) {
    let what = match out.kind {
        Kind::Hls => format!("HLS {}p", LADDER[out.step].height),
        Kind::Still => "still pictures".to_string(),
    };
    let result = serve(&out, &video).await;
    if let Err(e) = &result {
        warn!("Studio video {}: {}", what, e);
        *out.error.lock().unwrap() = e.clone();
    }
    OUTS.lock().unwrap().retain(|o| !Arc::ptr_eq(o, &out));
    out.fresh.notify_waiters();
    let _ = tokio::fs::remove_dir_all(&out.dir).await;
    info!("Studio video {}: stopped", what);
}

async fn serve(out: &Arc<Out>, video: &Arc<VideoHub>) -> Result<(), String> {
    let cam = video.render(out.step);
    let mut viewer = cam.add_viewer();
    struct Release<'a>(&'a Arc<VideoHub>, Arc<crate::studio_video::H264Camera>, Option<crate::studio_video::ViewerHandle>);
    impl Drop for Release<'_> {
        fn drop(&mut self) {
            if let Some(v) = self.2.take() {
                self.0.release(&self.1, &v);
            }
        }
    }
    if !cam.wait_ready(START_TIMEOUT.as_secs_f64()).await {
        let e = cam.init_codec().2;
        video.release(&cam, &viewer);
        return Err(if e.is_empty() { "The video did not start".into() } else { e });
    }
    if out.kind == Kind::Hls {
        tokio::fs::create_dir_all(&out.dir).await.map_err(|e| format!("No folder for HLS: {}", e))?;
    }
    let mut child = tokio::process::Command::new("ffmpeg")
        .args(ffmpeg_args(out))
        .stdin(Stdio::piped())
        .stdout(if out.kind == Kind::Still { Stdio::piped() } else { Stdio::null() })
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| {
            video.release(&cam, &viewer);
            format!("ffmpeg not started: {}", e)
        })?;
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take();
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
    // Still pictures: every JPEG ffmpeg writes becomes the newest picture
    let reader = stdout.map(|mut so| {
        let out = Arc::clone(out);
        tokio::spawn(async move {
            let mut buf = Vec::new();
            let mut chunk = vec![0u8; 128 * 1024];
            while let Ok(n) = so.read(&mut chunk).await {
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
                for jpeg in take_jpegs(&mut buf) {
                    let mut l = out.latest.lock().unwrap();
                    l.0 += 1;
                    l.1 = Some(Arc::new(jpeg));
                    drop(l);
                    out.fresh.notify_waiters();
                }
            }
        })
    });
    let rx = &mut viewer.rx;
    let mut check = tokio::time::interval(Duration::from_secs(1));
    let reason: String = loop {
        tokio::select! {
            frag = rx.recv() => {
                let Some(Some(f)) = frag else { break "the video stopped".into() };
                let Some((frame, _)) = crate::studio_webrtc::annex_b(&f) else { continue };
                if stdin.write_all(&frame).await.is_err() {
                    break "ffmpeg stopped".into();
                }
            }
            _ = check.tick() => {
                if out.used.lock().unwrap().elapsed() > IDLE_STOP {
                    break String::new();
                }
            }
        }
    };
    let _release = Release(video, cam, Some(viewer));
    drop(stdin);
    let _ = child.kill().await;
    if let Some(r) = reader {
        r.abort();
    }
    let e = errors.await.unwrap_or_default();
    if reason.is_empty() {
        Ok(())
    } else {
        Err(if e.is_empty() { reason } else { format!("{}: {}", reason, e) })
    }
}

/// The drawn video as one endless MPEG-TS stream (GET /api/studio/tv.ts): for a TV's own media player
/// (Play on TV, studio_dlna.rs), VLC or any player that opens a network address. One ffmpeg per viewer
/// repackages the render's H.264; it stops when the viewer goes (its pipe closes).
pub async fn ts_stream(video: &Arc<VideoHub>, step: usize) -> Result<impl futures_util::Stream<Item = Result<bytes::Bytes, std::io::Error>>, String> {
    let cam = video.render(step);
    let mut viewer = cam.add_viewer();
    if !cam.wait_ready(START_TIMEOUT.as_secs_f64()).await {
        let e = cam.init_codec().2;
        video.release(&cam, &viewer);
        return Err(if e.is_empty() { "The video did not start".into() } else { e });
    }
    let args = "-hide_banner -loglevel error -use_wallclock_as_timestamps 1 -f h264 -i pipe:0 -map 0:v -c copy -f mpegts -mpegts_flags +resend_headers -muxdelay 0 pipe:1";
    let mut child = match tokio::process::Command::new("ffmpeg").args(args.split(' ')).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true).spawn() {
        Ok(c) => c,
        Err(e) => {
            video.release(&cam, &viewer);
            return Err(format!("ffmpeg not started: {}", e));
        }
    };
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let video = Arc::clone(video);
    tokio::spawn(async move {
        // Feeds ffmpeg until the viewer is gone (ffmpeg ends on its closed pipe) or the video stops
        while let Some(Some(f)) = viewer.rx.recv().await {
            let Some((frame, _)) = crate::studio_webrtc::annex_b(&f) else { continue };
            if stdin.write_all(&frame).await.is_err() {
                break;
            }
        }
        video.release(&cam, &viewer);
        drop(child);
        info!("Studio video {}p stream: viewer gone", LADDER[step].height);
    });
    Ok(futures_util::stream::unfold(stdout, |mut so| async move {
        let mut buf = vec![0u8; 64 * 1024];
        match so.read(&mut buf).await {
            Ok(n) if n > 0 => {
                buf.truncate(n);
                Some((Ok(bytes::Bytes::from(buf)), so))
            }
            _ => None,
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn jpegs_from_a_stream() {
        let mut buf = vec![1, 2, 0xff, 0xd8, 9, 9, 0xff, 0xd9, 0xff, 0xd8, 7];
        let got = take_jpegs(&mut buf);
        assert_eq!(got, vec![vec![0xff, 0xd8, 9, 9, 0xff, 0xd9]]);
        assert_eq!(buf, vec![0xff, 0xd8, 7]);
        buf.extend([0xff, 0xd9]);
        assert_eq!(take_jpegs(&mut buf), vec![vec![0xff, 0xd8, 7, 0xff, 0xd9]]);
        assert!(buf.is_empty());
    }

    #[test]
    fn steps_by_height() {
        assert_eq!(step_of(1080), Some(0));
        assert_eq!(step_of(540), Some(2));
        assert_eq!(step_of(500), None);
    }
}
