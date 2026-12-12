//! This PC's network, as the TVs see it (Studio › Screens): cable or WiFi, the WiFi band, signal and power
//! saving. WiFi causes more stutter on TVs than old TVs do: 2.4 GHz is crowded and slow, and power saving
//! makes the PC answer late. Read with NetworkManager (nmcli) and iw; Linux only.
//! Also whether AutoGlow listens on port 80 too, for the short address http://<ip>/tv.

use serde_json::{json, Value};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};

/// AutoGlow also listens on port 80 (main.rs; needs CAP_NET_BIND_SERVICE, set up by install.sh)
pub static PORT80: AtomicBool = AtomicBool::new(false);

pub fn port80() -> bool {
    PORT80.load(Ordering::Relaxed)
}

/// The address a TV opens: http://<ip>/tv with port 80, else with AutoGlow's port
pub fn tv_url(ip: &str, port: u16) -> String {
    if ip.is_empty() {
        String::new()
    } else if port80() || port == 80 {
        format!("http://{}/tv", ip)
    } else {
        format!("http://{}:{}/tv", ip, port)
    }
}

fn run(cmd: &str, args: &[&str]) -> Option<String> {
    let o = Command::new(cmd).args(args).env("LC_ALL", "C").output().ok()?;
    o.status.success().then(|| String::from_utf8_lossy(&o.stdout).into_owned())
}

/// nmcli -t fields: ':' separates, '\:' is a colon inside a field
fn fields(line: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut esc = false;
    for c in line.chars() {
        match (esc, c) {
            (true, _) => {
                out.last_mut().unwrap().push(c);
                esc = false;
            }
            (false, '\\') => esc = true,
            (false, ':') => out.push(String::new()),
            _ => out.last_mut().unwrap().push(c),
        }
    }
    out
}

fn band(mhz: f64) -> &'static str {
    if mhz < 3000.0 {
        "2.4 GHz"
    } else if mhz < 5925.0 {
        "5 GHz"
    } else {
        "6 GHz"
    }
}

/// "freq: 2437.0", "signal: -53 dBm", "rx bitrate: 65.0 MBit/s ..." from `iw dev <dev> link`
fn iw_value(link: &str, key: &str) -> Option<f64> {
    link.lines().find_map(|l| l.trim().strip_prefix(key)).and_then(|v| v.split_whitespace().next()).and_then(|v| v.parse().ok())
}

/// The network device that holds this address (`ip -o -4 addr`)
fn device_of(ip: &str) -> Option<String> {
    let out = run("ip", &["-o", "-4", "addr", "show"])?;
    out.lines().find(|l| l.contains(&format!("inet {}/", ip))).and_then(|l| l.split_whitespace().nth(1)).map(str::to_string)
}

/// Every connected cable and WiFi link; `main` is the one TVs reach this PC through. `issues` (codes for
/// the page): wifi (no cable), band_24, power_save, weak_signal
pub fn check(lan_ip: &str) -> Value {
    let Some(out) = run("nmcli", &["-t", "-f", "DEVICE,TYPE,STATE,CONNECTION", "device"]) else {
        return json!({"available": false, "links": [], "issues": [], "port80": port80()});
    };
    let main = device_of(lan_ip);
    let mut links = Vec::new();
    let mut issues: Vec<&str> = Vec::new();
    for line in out.lines() {
        let f = fields(line);
        if f.len() < 4 || !f[2].starts_with("connected") || !(f[1] == "ethernet" || f[1] == "wifi") {
            continue;
        }
        let (dev, kind, name) = (&f[0], &f[1], &f[3]);
        let is_main = main.as_deref() == Some(dev.as_str());
        let mut l = json!({"device": dev, "type": kind, "name": name, "main": is_main});
        if kind == "wifi" {
            let link = run("iw", &["dev", dev, "link"]).unwrap_or_default();
            let freq = iw_value(&link, "freq:");
            let signal = iw_value(&link, "signal:");
            let power_save = run("iw", &["dev", dev, "get", "power_save"]).map(|p| p.contains(": on"));
            l["band"] = json!(freq.map(band));
            l["signal_dbm"] = json!(signal);
            l["rate_mbit"] = json!(iw_value(&link, "rx bitrate:"));
            l["power_save"] = json!(power_save);
            if is_main {
                issues.push("wifi");
                if freq.is_some_and(|f| f < 3000.0) {
                    issues.push("band_24");
                }
                if power_save == Some(true) {
                    issues.push("power_save");
                }
                if signal.is_some_and(|s| s < -70.0) {
                    issues.push("weak_signal");
                }
            }
        } else {
            let speed = std::fs::read_to_string(format!("/sys/class/net/{}/speed", dev)).ok().and_then(|s| s.trim().parse::<i64>().ok());
            l["rate_mbit"] = json!(speed.filter(|s| *s > 0));
        }
        links.push(l);
    }
    json!({"available": true, "links": links, "issues": issues, "port80": port80()})
}

/// Turn WiFi power saving off for the connection TVs reach this PC through (NetworkManager keeps it).
/// It takes effect when the WiFi reconnects; `reconnect` does that now (a few seconds without network).
pub fn power_save_off(lan_ip: &str, reconnect: bool) -> Result<Value, String> {
    let dev = device_of(lan_ip).ok_or("No network device found for this PC's address")?;
    let out = run("nmcli", &["-t", "-f", "GENERAL.CONNECTION", "device", "show", &dev]).ok_or("NetworkManager not reachable")?;
    let conn = out.lines().find_map(|l| l.strip_prefix("GENERAL.CONNECTION:")).map(|c| c.replace("\\:", ":")).filter(|c| !c.is_empty()).ok_or("No WiFi connection")?;
    let o = Command::new("nmcli").args(["connection", "modify", &conn, "802-11-wireless.powersave", "2"]).env("LC_ALL", "C").output().map_err(|e| e.to_string())?;
    if !o.status.success() {
        let err = String::from_utf8_lossy(&o.stderr).trim().to_string();
        return Err(format!("{} – run: sudo nmcli connection modify \"{}\" 802-11-wireless.powersave 2", if err.is_empty() { "Not allowed".into() } else { err }, conn));
    }
    // Some drivers take it without a reconnect
    let _ = Command::new("nmcli").args(["device", "reapply", &dev]).output();
    if reconnect {
        let _ = Command::new("nmcli").args(["connection", "up", &conn]).output();
    }
    let on = run("iw", &["dev", &dev, "get", "power_save"]).map(|p| p.contains(": on"));
    Ok(json!({"status": "ok", "connection": conn, "power_save": on}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nmcli_fields() {
        assert_eq!(fields("wlp0:wifi:connected:Cafe\\: 5G"), vec!["wlp0", "wifi", "connected", "Cafe: 5G"]);
    }

    #[test]
    fn iw_link() {
        let link = "Connected to aa (on w)\n\tSSID: X\n\tfreq: 2437.0\n\tsignal: -53 dBm\n\trx bitrate: 65.0 MBit/s MCS 7\n";
        assert_eq!(iw_value(link, "freq:"), Some(2437.0));
        assert_eq!(iw_value(link, "signal:"), Some(-53.0));
        assert_eq!(iw_value(link, "rx bitrate:"), Some(65.0));
        assert_eq!(band(5180.0), "5 GHz");
    }

    #[test]
    fn short_address() {
        assert_eq!(tv_url("10.0.0.2", 8080), "http://10.0.0.2:8080/tv");
        assert_eq!(tv_url("10.0.0.2", 80), "http://10.0.0.2/tv");
        assert_eq!(tv_url("", 8080), "");
    }
}
