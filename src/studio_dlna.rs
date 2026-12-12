//! Play on TV without a browser: most smart TVs since about 2010 have a media player that other devices
//! can send a video to (UPnP/DLNA "MediaRenderer"). AutoGlow finds them (SSDP search on the local network)
//! and tells one to play the drawn Studio video as an endless MPEG-TS stream (GET /api/studio/tv.ts,
//! studio_tv_out.rs). Studio › Screens lists them with Play and Stop.

use log::info;
use serde_json::{json, Value};
use std::net::UdpSocket;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const SEARCH_FOR: Duration = Duration::from_secs(3);
const RENDERER: &str = "urn:schemas-upnp-org:device:MediaRenderer:1";
const AV_TRANSPORT: &str = "urn:schemas-upnp-org:service:AVTransport:1";

#[derive(Clone)]
struct Renderer {
    id: String,
    name: String,
    model: String,
    control: String,
}

/// The renderers of the last search (Play and Stop name one by its id)
static FOUND: Mutex<Vec<Renderer>> = Mutex::new(Vec::new());

/// The text inside the first <tag>…</tag> (any namespace prefix)
fn tag(xml: &str, name: &str) -> Option<String> {
    let mut rest = xml;
    loop {
        let open = rest.find('<')?;
        rest = &rest[open + 1..];
        let end = rest.find('>')?;
        let head = &rest[..end];
        let tag_name = head.split_whitespace().next().unwrap_or("");
        let local = tag_name.rsplit(':').next().unwrap_or("");
        if local == name && !head.ends_with('/') {
            let body = &rest[end + 1..];
            let close = body.find(&format!("</{}>", tag_name))?;
            return Some(unescape(body[..close].trim()));
        }
    }
}

/// Every <tag>…</tag> block
fn blocks<'a>(xml: &'a str, name: &str) -> Vec<&'a str> {
    let (open, close) = (format!("<{}>", name), format!("</{}>", name));
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(a) = rest.find(&open) {
        let Some(b) = rest[a..].find(&close) else { break };
        out.push(&rest[a + open.len()..a + b]);
        rest = &rest[a + b + close.len()..];
    }
    out
}

fn unescape(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// A URL from a device description, made absolute against its base (URLBase or the description's own)
fn absolute(base: &str, url: &str) -> String {
    if url.starts_with("http://") || url.starts_with("https://") {
        return url.to_string();
    }
    let origin_end = base.find("://").map(|i| i + 3).and_then(|i| base[i..].find('/').map(|j| i + j)).unwrap_or(base.len());
    if url.starts_with('/') {
        format!("{}{}", &base[..origin_end], url)
    } else {
        let dir = base.rfind('/').filter(|i| *i >= origin_end).map_or(&base[..], |i| &base[..=i]);
        let sep = if dir.ends_with('/') { "" } else { "/" };
        format!("{}{}{}", dir, sep, url)
    }
}

fn describe(location: &str) -> Option<Renderer> {
    let xml = ureq::get(location).timeout(Duration::from_secs(3)).call().ok()?.into_string().ok()?;
    let base = tag(&xml, "URLBase").filter(|b| !b.is_empty()).unwrap_or_else(|| location.to_string());
    let control = blocks(&xml, "service").into_iter().find(|s| tag(s, "serviceType").is_some_and(|t| t.starts_with("urn:schemas-upnp-org:service:AVTransport:"))).and_then(|s| tag(s, "controlURL"))?;
    let maker = tag(&xml, "manufacturer").unwrap_or_default();
    let model = tag(&xml, "modelName").unwrap_or_default();
    Some(Renderer {
        id: location.to_string(),
        name: tag(&xml, "friendlyName").unwrap_or_else(|| model.clone()),
        model: format!("{} {}", maker, model).trim().to_string(),
        control: absolute(&base, &control),
    })
}

/// Search the local network (blocking, about SEARCH_FOR); `lan_ip` picks the network to search on
pub fn search(lan_ip: &str) -> Result<Vec<Value>, String> {
    let sock = UdpSocket::bind((if lan_ip.is_empty() { "0.0.0.0" } else { lan_ip }, 0)).map_err(|e| format!("No network: {}", e))?;
    sock.set_read_timeout(Some(Duration::from_millis(250))).ok();
    let msg = format!("M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: {}\r\n\r\n", RENDERER);
    for _ in 0..2 {
        sock.send_to(msg.as_bytes(), "239.255.255.250:1900").map_err(|e| format!("Search not sent: {}", e))?;
    }
    let mut locations: Vec<String> = Vec::new();
    let until = Instant::now() + SEARCH_FOR;
    let mut buf = [0u8; 2048];
    while Instant::now() < until {
        let Ok((n, _)) = sock.recv_from(&mut buf) else { continue };
        let text = String::from_utf8_lossy(&buf[..n]);
        let loc = text.lines().find_map(|l| l.split_once(':').filter(|(k, _)| k.trim().eq_ignore_ascii_case("location")).map(|(_, v)| v.trim().to_string()));
        if let Some(l) = loc.filter(|l| l.starts_with("http://") && !locations.contains(l)) {
            locations.push(l);
        }
    }
    let found: Vec<Renderer> = locations.iter().filter_map(|l| describe(l)).collect();
    let list = found.iter().map(|r| json!({"id": r.id, "name": r.name, "model": r.model})).collect();
    *FOUND.lock().unwrap() = found;
    Ok(list)
}

fn soap(r: &Renderer, action: &str, args: &str) -> Result<(), String> {
    let body = format!(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?><s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body><u:{a} xmlns:u=\"{t}\"><InstanceID>0</InstanceID>{args}</u:{a}></s:Body></s:Envelope>",
        a = action,
        t = AV_TRANSPORT,
        args = args
    );
    match ureq::post(&r.control)
        .timeout(Duration::from_secs(5))
        .set("Content-Type", "text/xml; charset=\"utf-8\"")
        .set("SOAPACTION", &format!("\"{}#{}\"", AV_TRANSPORT, action))
        .send_string(&body)
    {
        Ok(_) => Ok(()),
        Err(ureq::Error::Status(code, resp)) => {
            let text = resp.into_string().unwrap_or_default();
            let why = tag(&text, "errorDescription").unwrap_or_default();
            Err(format!("{} said no to {} ({}{})", r.name, action, code, if why.is_empty() { String::new() } else { format!(": {}", why) }))
        }
        Err(e) => Err(format!("{} not reached: {}", r.name, e)),
    }
}

fn find(id: &str) -> Result<Renderer, String> {
    FOUND.lock().unwrap().iter().find(|r| r.id == id).cloned().ok_or_else(|| "This TV is not in the list any more: search again".into())
}

/// Tell a renderer to play `url` (blocking)
pub fn play(id: &str, url: &str) -> Result<(), String> {
    let r = find(id)?;
    let _ = soap(&r, "Stop", "");
    let meta = format!(
        "<DIDL-Lite xmlns=\"urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:upnp=\"urn:schemas-upnp-org:metadata-1-0/upnp/\"><item id=\"0\" parentID=\"-1\" restricted=\"1\"><dc:title>AutoGlow Studio</dc:title><upnp:class>object.item.videoItem</upnp:class><res protocolInfo=\"http-get:*:video/mp2t:DLNA.ORG_OP=00;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000\">{}</res></item></DIDL-Lite>",
        escape(url)
    );
    soap(&r, "SetAVTransportURI", &format!("<CurrentURI>{}</CurrentURI><CurrentURIMetaData>{}</CurrentURIMetaData>", escape(url), escape(&meta)))?;
    soap(&r, "Play", "<Speed>1</Speed>")?;
    info!("Studio video: playing on {} ({})", r.name, r.model);
    Ok(())
}

pub fn stop(id: &str) -> Result<(), String> {
    let r = find(id)?;
    soap(&r, "Stop", "")?;
    info!("Studio video: stopped on {}", r.name);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn description() {
        let xml = r#"<root><URLBase>http://10.0.0.5:9197/</URLBase><device><friendlyName>[TV] Living room</friendlyName><manufacturer>Samsung</manufacturer><modelName>UE55</modelName>
          <serviceList><service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>/rc</controlURL></service>
          <service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>upnp/control/AVTransport1</controlURL></service></serviceList></device></root>"#;
        assert_eq!(tag(xml, "friendlyName").as_deref(), Some("[TV] Living room"));
        let svc = blocks(xml, "service");
        assert_eq!(svc.len(), 2);
        let c = svc.iter().find(|s| tag(s, "serviceType").unwrap().contains("AVTransport")).and_then(|s| tag(s, "controlURL")).unwrap();
        assert_eq!(absolute("http://10.0.0.5:9197/", &c), "http://10.0.0.5:9197/upnp/control/AVTransport1");
        assert_eq!(absolute("http://10.0.0.5:9197/dmr/desc.xml", "/av"), "http://10.0.0.5:9197/av");
        assert_eq!(absolute("http://10.0.0.5:9197/dmr/desc.xml", "av"), "http://10.0.0.5:9197/dmr/av");
        assert_eq!(tag("<s:Fault><errorDescription>Bad &amp; wrong</errorDescription></s:Fault>", "errorDescription").as_deref(), Some("Bad & wrong"));
    }
}
