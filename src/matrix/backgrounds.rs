//! Moving pictures for a whole matrix. Each is drawn from the time alone, so a preview and the lights match.

use super::canvas::*;

/// id, name. The page and the moments pick from these.
pub const BACKGROUNDS: [(&str, &str); 24] = [
    ("none", "None"),
    ("solid", "Colour"),
    ("flash", "Flash"),
    ("shockwave", "Shockwave"),
    ("fireworks", "Fireworks"),
    ("confetti", "Confetti"),
    ("fire", "Fire"),
    ("lightning", "Lightning"),
    ("rainbow", "Rainbow"),
    ("plasma", "Plasma"),
    ("lava", "Lava lamp"),
    ("aurora", "Aurora"),
    ("rain", "Code rain"),
    ("stars", "Stars"),
    ("warp", "Warp speed"),
    ("spiral", "Spiral"),
    ("tunnel", "Tunnel"),
    ("scan", "Scanner"),
    ("bars", "Equalizer"),
    ("flag", "Finish flag"),
    ("hearts", "Hearts"),
    ("snow", "Snow"),
    ("water", "Water"),
    ("board", "Dartboard"),
];

/// A random-looking number 0..1 that is always the same for the same n
pub fn rnd(n: i64) -> f32 {
    let mut x = (n as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ 0x1234_5678_9ABC_DEF1;
    x = (x ^ (x >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    ((x ^ (x >> 31)) >> 40) as f32 / (1u64 << 24) as f32
}

/// Smooth noise 0..1
fn noise(x: f32, y: f32) -> f32 {
    let (x0, y0) = (x.floor(), y.floor());
    let s = |v: f32| v * v * (3.0 - 2.0 * v);
    let (fx, fy) = (s(x - x0), s(y - y0));
    let v = |dx: i64, dy: i64| rnd((x0 as i64 + dx) * 7919 + (y0 as i64 + dy) * 104_729);
    let top = v(0, 0) + (v(1, 0) - v(0, 0)) * fx;
    let low = v(0, 1) + (v(1, 1) - v(0, 1)) * fx;
    top + (low - top) * fy
}

fn heat(v: f32) -> Rgb {
    let v = v.clamp(0.0, 1.0);
    if v < 0.4 {
        mix([0.0; 3], [200.0, 15.0, 0.0], v / 0.4)
    } else if v < 0.75 {
        mix([200.0, 15.0, 0.0], [255.0, 130.0, 0.0], (v - 0.4) / 0.35)
    } else {
        mix([255.0, 130.0, 0.0], [255.0, 235.0, 120.0], (v - 0.75) / 0.25)
    }
}

/// A dartboard in a box, its centre and radius as they fall between LEDs
pub fn dartboard(c: &mut Canvas, cx: f32, cy: f32, r: f32, turn: f32, light: f32) {
    let (red, green) = ([230.0, 20.0, 25.0], [0.0, 165.0, 60.0]);
    for y in 0..c.h {
        for x in 0..c.w {
            let (dx, dy) = (x as f32 - cx, y as f32 - cy);
            let d = (dx * dx + dy * dy).sqrt() / r;
            if d > 1.04 {
                continue;
            }
            let sector = ((dy.atan2(dx) / std::f32::consts::TAU + turn + 0.025) * 20.0).floor() as i64;
            let even = sector.rem_euclid(2) == 0;
            let px = 0.5 / r;
            let ring = d > 1.0 - 2.0 * px.min(0.1) || (d - 0.58).abs() < px.min(0.07);
            let col = if d < px.max(0.09) {
                red
            } else if d < (2.2 * px).max(0.17) && r > 5.0 {
                green
            } else if ring {
                if even { red } else { green }
            } else if even {
                [12.0, 12.0, 16.0]
            } else {
                [200.0, 170.0, 120.0]
            };
            c.set(x, y, scale(col, light));
        }
    }
}

/// c1: the moment's colour. t: seconds since it began
pub fn draw(id: &str, c: &mut Canvas, t: f32, c1: Rgb) {
    let (w, h) = (c.w, c.h);
    let (wf, hf) = (w as f32, h as f32);
    let (cx, cy) = ((wf - 1.0) / 2.0, (hf - 1.0) / 2.0);
    let reach = (cx * cx + cy * cy).sqrt().max(1.0);
    let area = (w * h) as i64;
    let mut each = |f: &dyn Fn(f32, f32) -> Rgb| {
        for y in 0..h {
            for x in 0..w {
                c.set(x, y, f(x as f32, y as f32));
            }
        }
    };
    match id {
        "solid" => each(&|_, _| scale(c1, 0.55 + 0.25 * (t * 2.4).sin())),
        // Two flashes a second at most, for anyone sensitive to flicker
        "flash" => each(&|_, _| scale(c1, (1.0 - (t * 2.0).fract()).powi(2))),
        "shockwave" => each(&|x, y| {
            let d = ((x - cx).powi(2) + (y - cy).powi(2)).sqrt();
            let mut v = 0.0f32;
            for k in 0..3 {
                let r = ((t * 0.9 - k as f32 * 0.33).rem_euclid(1.0)) * (reach + 3.0);
                if t * 0.9 >= k as f32 * 0.33 {
                    v = v.max((1.0 - (d - r).abs() / 1.6).max(0.0) * (1.0 - r / (reach + 4.0)));
                }
            }
            mix(scale(c1, v), WHITE, (v - 0.8) * 2.0)
        }),
        "rainbow" => each(&|x, y| hue((x + y) / (wf + hf) * 1.2 - t * 0.35, 0.9)),
        "plasma" => each(&|x, y| {
            let v = (x * 0.35 + t).sin() + (y * 0.45 - t * 1.2).sin() + ((x + y) * 0.25 + t * 0.7).sin() + (((x - cx).powi(2) + (y - cy).powi(2)).sqrt() * 0.5 - t * 1.5).sin();
            hue(v * 0.14 + t * 0.05, 0.85)
        }),
        "lava" => each(&|x, y| {
            let mut f = 0.0;
            for k in 0..4 {
                let k = k as f32;
                let bx = cx + cx * 0.85 * (t * (0.23 + k * 0.07) + k * 2.1).sin();
                let by = cy + (cy + 1.0) * (t * (0.31 + k * 0.05) + k * 1.3).cos();
                f += (hf * 0.17).powi(2).max(1.6) / ((x - bx).powi(2) + (y - by).powi(2) + 0.4);
            }
            let v = ((f - 0.35) * 1.3).clamp(0.0, 1.0);
            mix(scale(c1, 0.10), mix(c1, WHITE, (f - 1.8) * 0.2), v)
        }),
        "aurora" => each(&|x, y| {
            let edge = hf * (0.25 + 0.6 * noise(x * 0.16 + t * 0.35, t * 0.2));
            let v = (1.0 - (y - edge).abs() / (hf * 0.55)).clamp(0.0, 1.0).powf(1.4);
            scale(hue(0.33 + 0.35 * noise(x * 0.09 - t * 0.12, 7.0), 1.0), v * 0.8)
        }),
        "fire" => each(&|x, y| {
            let low = (y + 1.0) / hf;
            let n = noise(x * 0.45, y * 0.35 + t * 5.0) * 0.65 + noise(x * 0.9 + 40.0, y * 0.7 + t * 8.0) * 0.35;
            heat(low * 1.15 + n * 0.95 - 0.85)
        }),
        "spiral" => each(&|x, y| {
            let (dx, dy) = (x - cx, y - cy);
            let a = dy.atan2(dx) / std::f32::consts::TAU;
            let v = ((a * 2.0 + (dx * dx + dy * dy).sqrt() * 0.13 - t * 0.9) * std::f32::consts::TAU).sin();
            scale(c1, (v * 0.5 + 0.5).powi(2))
        }),
        "tunnel" => each(&|x, y| {
            let d = ((x - cx).abs() / wf * hf.max(8.0)).max((y - cy).abs());
            let v = ((d * 0.42 - t * 1.3).fract() + 1.0).fract();
            scale(c1, if v < 0.4 { (d / cy.max(1.0)).clamp(0.25, 1.0) } else { 0.03 })
        }),
        "scan" => {
            let p = (t * 0.8).rem_euclid(2.0);
            let (head, dir) = if p < 1.0 { (p * (wf - 1.0), 1.0) } else { ((2.0 - p) * (wf - 1.0), -1.0) };
            each(&|x, _| {
                let behind = (head - x) * dir;
                scale(c1, if behind < -1.0 { 0.0 } else { (1.0 - behind.abs() / (wf * 0.35)).max(0.0).powi(2) })
            })
        }
        "bars" => each(&|x, y| {
            let bar = (x / 2.0).floor();
            let top = noise(bar * 1.7, t * 3.2) * 0.75 + noise(bar * 0.6 + 9.0, t * 6.0) * 0.35;
            let up = (hf - y) / hf;
            if up > top || (w >= 16 && x as i32 % 2 == 1 && w % 2 == 1) {
                return [0.0; 3];
            }
            hue(0.36 - up * 0.36, 0.85)
        }),
        "flag" => each(&|x, y| {
            let size = (hf / 4.0).max(2.0);
            let wave = (x * 0.35 - t * 5.0).sin();
            let on = ((x / size).floor() + ((y + wave * 0.9 + 20.0 * size) / size).floor()) as i64 % 2 == 0;
            scale(if on { [235.0; 3] } else { [0.0; 3] }, 0.75 + 0.25 * wave)
        }),
        "water" => each(&|x, y| {
            let top = hf * 0.35 + (x * 0.5 + t * 2.2).sin() * hf * 0.07 + (x * 0.23 - t * 1.4).sin() * hf * 0.07;
            if y < top - 0.5 {
                [0.0; 3]
            } else if y < top + 0.5 {
                [150.0, 220.0, 255.0]
            } else {
                scale(mix([0.0, 130.0, 255.0], [0.0, 15.0, 90.0], (y - top) / hf), 0.75 + 0.25 * noise(x * 0.5 + t, y * 0.5))
            }
        }),
        "lightning" => {
            let beat = (t / 0.8).floor() as i64;
            let p = (t / 0.8).fract();
            let v = (1.0 - p * 1.8).max(0.0);
            each(&|_, _| scale(mix(c1, WHITE, 0.3), v * v * 0.35));
            let mut x = rnd(beat * 31 + 5) * wf;
            for y in 0..h {
                let next = x + (rnd(beat * 977 + y as i64) - 0.5) * 4.0;
                let (a, b) = (x.min(next).round() as i32, x.max(next).round() as i32);
                for xx in a..=b {
                    c.add(xx, y, scale([235.0, 240.0, 255.0], v));
                }
                x = next;
            }
        }
        "rain" => {
            for x in 0..w as i64 {
                let speed = hf * (0.45 + rnd(x * 13 + 1) * 0.7);
                let tail = hf * (0.4 + rnd(x * 17 + 3) * 0.5);
                let head = (t * speed + rnd(x * 7 + 2) * hf * 2.0) % (hf + tail);
                for y in 0..h {
                    let behind = head - y as f32;
                    if (0.0..tail).contains(&behind) {
                        let v = 1.0 - behind / tail;
                        let col = if behind < 1.0 { mix(c1, WHITE, 0.6) } else { scale(c1, v * v * (0.6 + 0.4 * rnd(x * 91 + y as i64 * 7 + (t * 6.0) as i64))) };
                        c.set(x as i32, y, col);
                    }
                }
            }
        }
        "stars" => {
            for i in 0..(area / 9).max(6) {
                let life = 1.2 + rnd(i) * 2.0;
                let p = t / life + rnd(i + 500);
                let n = p.floor() as i64;
                let v = (p.fract() * std::f32::consts::PI).sin().powi(3);
                let col = mix(WHITE, c1, rnd(i + 900 + n));
                c.add((rnd(i * 3 + n * 101) * wf) as i32, (rnd(i * 5 + n * 211) * hf) as i32, scale(col, v));
            }
        }
        "warp" => {
            for i in 0..(area / 8).max(10) {
                let p = t * 0.9 + rnd(i * 3 + 1);
                let n = p.floor() as i64;
                let a = rnd(i * 7 + n * 53) * std::f32::consts::TAU;
                let d = p.fract().powi(2) * (reach + 2.0);
                for k in 0..3 {
                    let q = (d - k as f32 * 0.8 * p.fract()).max(0.0);
                    c.glow(cx + a.cos() * q, cy + a.sin() * q, scale(mix(WHITE, c1, 0.4), p.fract() / (1.0 + k as f32)));
                }
            }
        }
        "fireworks" => {
            let shows = (w / 14 + 2).min(6) as i64;
            for k in 0..shows {
                let p = t / 1.5 + k as f32 / shows as f32;
                let n = p.floor() as i64;
                let q = p.fract();
                let seed = n * 97 + k * 13;
                let (bx, by) = (wf * (0.12 + 0.76 * rnd(seed)), hf * (0.2 + 0.35 * rnd(seed + 1)));
                let col = hue(rnd(seed + 2), 1.0);
                if q < 0.3 {
                    let y = hf + (by - hf) * (q / 0.3);
                    c.glow(bx, y, [255.0, 220.0, 150.0]);
                    c.glow(bx, y + 1.0, [90.0, 50.0, 10.0]);
                    continue;
                }
                let e = (q - 0.3) / 0.7;
                let r = hf.max(8.0) * 0.55 * (1.0 - (1.0 - e).powi(3));
                for i in 0..16 {
                    let a = i as f32 / 16.0 * std::f32::consts::TAU;
                    let rr = r * if i % 2 == 0 { 1.0 } else { 0.6 };
                    let c2 = mix(WHITE, col, e * 4.0);
                    c.glow(bx + a.cos() * rr, by + a.sin() * rr + e * e * hf * 0.2, scale(c2, (1.0 - e).powf(0.8)));
                }
            }
        }
        "confetti" => {
            for i in 0..(area / 7).max(8) {
                let speed = hf * (0.35 + rnd(i) * 0.5);
                let y = (t * speed + rnd(i + 77) * hf * 1.4) % (hf * 1.4) - hf * 0.2;
                let x = rnd(i + 31) * wf + (t * 3.0 + i as f32).sin() * 1.2;
                let turning = 0.45 + 0.55 * (t * (4.0 + rnd(i) * 5.0) + i as f32).sin().abs();
                c.set(x.round() as i32, y.round() as i32, hue(rnd(i + 11), turning));
            }
        }
        "snow" => {
            for i in 0..(area / 10).max(6) {
                let near = rnd(i + 5);
                let y = (t * hf * (0.12 + near * 0.2) + rnd(i + 9) * hf) % hf;
                let x = (rnd(i + 21) * wf + (t * 0.8 + i as f32).sin() * 1.5).rem_euclid(wf);
                c.add(x as i32, y as i32, scale([210.0, 230.0, 255.0], 0.25 + near * 0.75));
            }
        }
        "hearts" => {
            const HEART: [u8; 4] = [0b01010, 0b11111, 0b01110, 0b00100];
            for i in 0..(w / 5).max(2) as i64 {
                let y = hf - (t * hf * (0.35 + rnd(i) * 0.3) + rnd(i + 3) * (hf + 5.0)) % (hf + 5.0);
                let x = rnd(i + 8) * (wf - 4.0) + (t * 2.0 + i as f32).sin();
                for (r, bits) in HEART.iter().enumerate() {
                    for k in 0..5 {
                        if bits >> k & 1 == 1 {
                            c.set(x as i32 + k, y as i32 + r as i32, scale([255.0, 25.0, 70.0], 0.45 + 0.55 * rnd(i + 40)));
                        }
                    }
                }
            }
        }
        "board" => {
            let n = (wf / (hf * 1.4)).floor().max(1.0) as i32;
            for k in 0..n {
                let bx = wf * (k as f32 + 0.5) / n as f32 - 0.5;
                dartboard(c, bx, cy, hf.min(wf) / 2.0, t * 0.03 * if k % 2 == 0 { 1.0 } else { -1.0 }, 0.85);
            }
        }
        _ => {}
    }
}
