//! AutoGlow 2: real-time WLED lighting for Autodarts.
//!
//! The web server and orchestrator: loads config.json, starts the engine (game events -> lights), the
//! Chrome extension bridge, Classic mode and the Studio, registers autoglow.local over mDNS and serves the
//! web UI with its REST API and WebSockets on port 8080 (AUTOGLOW_PORT).
//!
//!     autoglow            run the server
//!     autoglow id         print the Chrome extension ID (creates the signing key if needed)
//!     autoglow version    print the version

mod autodarts;
mod classic;
mod dashboard;
mod discovery;
mod effects;
mod engine;
mod errors;
mod event_presets;
mod extension;
mod flow;
mod flow_catalog;
mod flow_runtime;
mod game_flow;
mod http;
mod led_thread;
mod lobby;
mod look;
mod legacy_cleanup;
mod models;
mod matrix;
mod overlay;
mod player_camera;
mod py;
mod pyrandom;
mod routes;
mod security;
mod server;
mod storage;
mod studio;
mod studio_autotune;
mod studio_camera;
mod studio_darts;
mod studio_dlna;
mod studio_guard;
mod studio_network;
mod studio_pc_screen;
mod studio_render;
mod studio_tv_out;
mod studio_video;
mod studio_webrtc;
mod club;
mod club_screen;
mod tournament;
mod wled;
mod wled_layout;
#[cfg(test)]
mod tests;

use log::{info, warn, LevelFilter, Log, Metadata, Record};
use std::io::Write;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

const LOG_MAX_BYTES: u64 = 5 * 1024 * 1024;
const LOG_BACKUPS: usize = 3;

/// Console and autoglow.log (5 MB, 3 rotated copies), in the format the Python version wrote
struct Logger {
    path: PathBuf,
    file: Mutex<Option<std::fs::File>>,
}

impl Logger {
    fn rotate(&self, f: &mut Option<std::fs::File>) {
        *f = None;
        for i in (1..LOG_BACKUPS).rev() {
            let _ = std::fs::rename(format!("{}.{}", self.path.display(), i), format!("{}.{}", self.path.display(), i + 1));
        }
        let _ = std::fs::rename(&self.path, format!("{}.1", self.path.display()));
        *f = std::fs::OpenOptions::new().create(true).append(true).open(&self.path).ok();
    }
}

impl Log for Logger {
    fn enabled(&self, m: &Metadata) -> bool {
        m.level() <= log::Level::Info || std::env::var("AUTOGLOW_DEBUG").is_ok()
    }

    fn log(&self, r: &Record) {
        if !self.enabled(r.metadata()) {
            return;
        }
        let target = r.target();
        // Only AutoGlow's own messages (the libraries are noisy at info level)
        if !target.starts_with("autoglow") {
            if r.level() > log::Level::Warn {
                return;
            }
        }
        let level = match r.level() {
            log::Level::Error => "ERROR",
            log::Level::Warn => "WARNING",
            log::Level::Info => "INFO",
            _ => "DEBUG",
        };
        let name = target.replace("::", ".");
        let line = format!("{} [{}] {}: {}\n", chrono::Local::now().format("%Y-%m-%d %H:%M:%S,%3f"), level, name, r.args());
        let _ = std::io::stdout().write_all(line.as_bytes());
        let mut f = self.file.lock().unwrap();
        if f.as_ref().and_then(|x| x.metadata().ok()).map_or(false, |m| m.len() >= LOG_MAX_BYTES) {
            self.rotate(&mut f);
        }
        if let Some(file) = f.as_mut() {
            let _ = file.write_all(line.as_bytes());
        }
    }

    fn flush(&self) {}
}

fn init_logging() {
    let path = storage::project_root().join("autoglow.log");
    let file = std::fs::OpenOptions::new().create(true).append(true).open(&path).ok();
    let logger = Box::leak(Box::new(Logger { path, file: Mutex::new(file) }));
    let _ = log::set_logger(logger);
    log::set_max_level(if std::env::var("AUTOGLOW_DEBUG").is_ok() { LevelFilter::Debug } else { LevelFilter::Info });
}

/// Another PC on the network already answers to autoglow.local (several boards in one room)
fn autoglow_local_taken(d: &mdns_sd::ServiceDaemon) -> bool {
    let Ok(rx) = d.browse("_http._tcp.local.") else { return false };
    let local = discovery::local_ips();
    let end = std::time::Instant::now() + std::time::Duration::from_millis(1500);
    let mut taken = false;
    while let Some(left) = end.checked_duration_since(std::time::Instant::now()) {
        match rx.recv_timeout(left) {
            Ok(mdns_sd::ServiceEvent::ServiceResolved(info)) => {
                if info.get_hostname().eq_ignore_ascii_case("autoglow.local.") && info.get_addresses().iter().any(|a| !local.contains(&a.to_string())) {
                    taken = true;
                    break;
                }
            }
            Ok(_) => {}
            Err(_) => break,
        }
    }
    let _ = d.stop_browse("_http._tcp.local.");
    taken
}

/// AutoGlow on the local network as autoglow.local (mDNS), or autoglow-<hostname>.local when another
/// AutoGlow has that name already
fn register_mdns(port: u16) -> Option<mdns_sd::ServiceDaemon> {
    let d = mdns_sd::ServiceDaemon::new().map_err(|e| warn!("Failed to register mDNS service: {}", e)).ok()?;
    let ip = discovery::primary_ipv4().map(|i| i.to_string()).unwrap_or_else(|| "127.0.0.1".into());
    let props = [("path", "/")];
    let (instance, host) = if autoglow_local_taken(&d) {
        // Hostnames repeat (every Fedora PC is "fedora"); the last part of the IP address does not
        let me = discovery::primary_ipv4().map(|i| i.octets()[3].to_string()).unwrap_or_else(|| "2".into());
        warn!("Another AutoGlow already uses autoglow.local; this one is autoglow-{}.local", me);
        (format!("AutoGlow {}", me), format!("autoglow-{}.local.", me))
    } else {
        ("AutoGlow".to_string(), "autoglow.local.".to_string())
    };
    match mdns_sd::ServiceInfo::new("_http._tcp.local.", &instance, &host, ip.as_str(), port, &props[..]) {
        Ok(info) => match d.register(info) {
            Ok(()) => info!("Registered mDNS: http://{}:{} on {}", host.trim_end_matches('.'), port, ip),
            Err(e) => warn!("Failed to register mDNS service: {}", e),
        },
        Err(e) => warn!("Failed to register mDNS service: {}", e),
    }
    Some(d)
}

/// Read the live layout of every controller and take it into the config (they may have been changed
/// on WLED's own page or by a power cycle)
async fn sync_hardware_on_boot(engine: Arc<engine::Engine>) {
    let ips: Vec<String> = {
        let mut v: Vec<String> = engine.cfg().devices.iter().map(|d| d.ip.trim().to_string()).filter(|i| !i.is_empty()).collect();
        v.sort();
        v.dedup();
        v
    };
    let mut live = std::collections::HashMap::new();
    for ip in ips {
        let ip2 = ip.clone();
        if let Ok(info) = tokio::task::spawn_blocking(move || wled::fetch_live_device_info(&ip2, 0.4)).await {
            live.insert(ip, info);
        }
    }
    let snap = {
        let mut c = engine.cfg();
        let mut changed = false;
        for d in c.devices.iter_mut() {
            if let Some(info) = live.get(d.ip.trim()) {
                if wled_layout::adopt_live_layout(d, info) {
                    if let Some(n) = info.get("name").and_then(|v| v.as_str()).filter(|n| !n.is_empty()) {
                        d.name = n.to_string();
                    }
                    changed = true;
                }
            }
        }
        changed.then(|| c.clone())
    };
    if let Some(mut s) = snap {
        storage::save_app_config(&mut s, &engine.config_path);
        engine.sync_drivers(&s);
        info!("Synchronized device configuration with live physical WLED hardware on boot.");
    }
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let term = async {
        if let Ok(mut s) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            s.recv().await;
        }
    };
    #[cfg(not(unix))]
    let term = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => {},
        _ = term => {},
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("id") => match extension::load_or_create_key(&extension::key_path()) {
            Ok(k) => {
                println!("{}", extension::extension_id(&k));
                return;
            }
            Err(e) => {
                eprintln!("Could not read or create the extension key: {}", e);
                std::process::exit(1);
            }
        },
        Some("version") | Some("--version") => {
            println!("AutoGlow 2 v{}", VERSION);
            return;
        }
        Some(other) => {
            eprintln!("Unknown command '{}'. Usage: autoglow [id|version]", other);
            std::process::exit(2);
        }
        None => {}
    }
    init_logging();
    legacy_cleanup::remove_legacy_files(storage::project_root());
    // One worker thread is enough (like the Python event loop); blocking work goes to spawn_blocking,
    // the LED stream and the cameras have threads of their own
    let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().expect("tokio runtime");
    rt.block_on(run());
}

async fn run() {
    let port: u16 = std::env::var("AUTOGLOW_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8080);
    let config_path = storage::resolve_config_path(std::env::var("AUTOGLOW_CONFIG").ok().as_deref());
    let mut cfg = storage::load_app_config(&config_path);
    if storage::sync_presets_with_disk(&mut cfg, &storage::presets_dir(), true) {
        storage::save_app_config(&mut cfg, &config_path);
    }
    // Game data comes from the AutoGlow Chrome extension; earlier builds stored a pairing key for it
    if cfg.extra.shift_remove("autodarts_bridge_key").is_some() {
        storage::save_app_config(&mut cfg, &config_path);
    }
    let board_id = if !cfg.autodarts_board_id.is_empty() { cfg.autodarts_board_id.clone() } else { cfg.extra.get("autodarts_board_id").map(py::py_str).unwrap_or_default() };
    let bridge = autodarts::AutodartsBridge::new(&board_id);
    info!("Autodarts source: Chrome extension bridge (direct cloud login on hold)");

    let engine = engine::Engine::new(cfg, config_path.clone(), Some(bridge));
    engine.start().await;
    tokio::spawn(sync_hardware_on_boot(Arc::clone(&engine)));

    let classic = classic::ClassicMode::new(storage::data_dir(&config_path).join("classic.json"));
    classic.start().await;
    let studio = Arc::new(studio::Studio::new());
    let cameras = Arc::new(studio_camera::CameraHub::new());
    let darts = Arc::new(studio_darts::DartTracker::new());
    tokio::spawn(Arc::clone(&darts).run(Arc::clone(&studio)));
    let video = Arc::new(studio_video::VideoHub::new(Arc::clone(&cameras)));
    let tournaments = tournament::Tournaments::new(storage::data_dir(&config_path), engine.autodarts.clone(), port);
    tournaments.start();
    let club = club::Club::new(storage::data_dir(&config_path), Arc::clone(&studio), Arc::clone(&tournaments), engine.autodarts.clone());
    club.start();

    let state = Arc::new(server::AppState {
        engine: Arc::clone(&engine),
        web_dir: storage::project_root().join("web"),
        classic: Arc::clone(&classic),
        studio,
        dashboard: Arc::new(dashboard::Dashboard::new()),
        presets: Arc::new(event_presets::EventPresets::new()),
        cameras: Arc::clone(&cameras),
        darts,
        video: Arc::clone(&video),
        tournaments,
        club,
    });
    tokio::spawn(player_camera::run(Arc::clone(&state)));
    // Studio video: dart detection comes first; the Studio on this PC's own screen (HDMI), when chosen
    studio_guard::spawn();
    studio_pc_screen::spawn(storage::data_dir(&config_path));
    let app = server::build_router(Arc::clone(&state)).into_make_service_with_connect_info::<SocketAddr>();

    let v4 = match tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
        Ok(l) => l,
        Err(e) => {
            log::error!("Could not listen on port {}: {}", port, e);
            std::process::exit(1);
        }
    };
    // "localhost" resolves to ::1 first on many systems, so also listen on IPv6 where it exists
    let v6 = {
        let sock = socket2::Socket::new(socket2::Domain::IPV6, socket2::Type::STREAM, None);
        sock.and_then(|s| {
            s.set_only_v6(true)?;
            s.set_reuse_address(true)?;
            s.bind(&SocketAddr::from((std::net::Ipv6Addr::UNSPECIFIED, port)).into())?;
            s.listen(1024)?;
            s.set_nonblocking(true)?;
            tokio::net::TcpListener::from_std(s.into())
        })
    };
    // Also port 80 where allowed (install.sh gives the service CAP_NET_BIND_SERVICE): TVs then open
    // http://<ip>/tv without a port
    if port != 80 {
        match tokio::net::TcpListener::bind(("0.0.0.0", 80)).await {
            Ok(l80) => {
                studio_network::PORT80.store(true, std::sync::atomic::Ordering::Relaxed);
                info!("Also listening on port 80 (http://<this PC>/tv)");
                let app80 = app.clone();
                tokio::spawn(async move { axum::serve(l80, app80).with_graceful_shutdown(shutdown_signal()).await });
            }
            Err(e) => info!("Port 80 not used ({}): TVs open the address with :{}", e, port),
        }
    }
    let mdns = tokio::task::spawn_blocking(move || register_mdns(port)).await.ok().flatten();
    info!("AutoGlow 2 v{} Web Server running at http://localhost:{}", VERSION, port);
    info!("LED engine: Rust (steady 50 FPS on its own thread)");

    let s4 = axum::serve(v4, app.clone()).with_graceful_shutdown(shutdown_signal());
    match v6 {
        Ok(l6) => {
            let s6 = axum::serve(l6, app).with_graceful_shutdown(shutdown_signal());
            let _ = tokio::join!(s4, s6);
        }
        Err(e) => {
            info!("IPv6 listener not available ({}); serving on IPv4 only", e);
            let _ = s4.await;
        }
    }
    info!("Shutting down...");
    video.stop_all();
    cameras.stop_all();
    classic.stop().await;
    engine.stop().await;
    if let Some(d) = mdns {
        let _ = d.shutdown();
    }
}
