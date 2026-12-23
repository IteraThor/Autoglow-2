use super::acts::ACTS;
use super::canvas::*;
use super::font::Font;
use super::layout::MatrixLayout;
use super::looks::looks;
use super::picture::*;
use super::runtime::{dart_name, hit_card, only_matrices};
use super::show::*;
use super::Panel;
use crate::models::{DartEvent, DartEventType, DeviceConfig, SegmentConfig};
use crate::wled_layout::{segments_from_wled, wled_bounds};
use serde_json::json;
use std::sync::Arc;

const SIZES: [(i64, i64); 9] = [(8, 8), (16, 8), (16, 16), (32, 8), (64, 8), (32, 16), (48, 16), (32, 32), (8, 32)];

fn led(l: &MatrixLayout, x: i64, y: i64) -> usize {
    l.map()[(y * l.width() + x) as usize]
}

#[test]
fn wiring_puts_every_place_on_its_own_led() {
    for corner in ["tl", "tr", "bl", "br"] {
        for bits in 0..8 {
            let l = MatrixLayout { px: 2, py: 2, corner: corner.into(), columns: bits & 1 > 0, zigzag: bits & 2 > 0, panel_zigzag: bits & 4 > 0, ..MatrixLayout::new(8, 4) };
            let mut m = l.map();
            m.sort();
            assert_eq!(m, (0..128).collect::<Vec<_>>());
        }
    }
    // The usual 16x16: rows, every second one back
    let l = MatrixLayout::new(16, 16);
    assert_eq!((led(&l, 0, 0), led(&l, 15, 0), led(&l, 15, 1), led(&l, 0, 1), led(&l, 0, 2)), (0, 15, 16, 31, 32));
    // The usual 32x8 from the bottom right: columns up and down
    let l = MatrixLayout { corner: "br".into(), columns: true, ..MatrixLayout::new(32, 8) };
    assert_eq!((led(&l, 31, 7), led(&l, 31, 0), led(&l, 30, 0), led(&l, 30, 7), led(&l, 0, 7)), (0, 7, 8, 15, 255));
    // Three 16x16 beside each other: the second panel starts at LED 256
    let l = MatrixLayout { px: 3, ..MatrixLayout::new(16, 16) };
    assert_eq!((led(&l, 16, 0), led(&l, 47, 15)), (256, 2 * 256 + 240));
    // WLED's own 2D setup takes the picture as it is
    assert_eq!(MatrixLayout::for_wled2d(16, 16).map(), (0..256).collect::<Vec<_>>());
}

#[test]
fn a_matrix_survives_the_config_and_the_controllers_layout() {
    let hw = [json!({"start": 0, "len": 256, "pin": [16], "type": 22}), json!({"start": 256, "len": 30, "pin": [2], "type": 22})];
    let live = [json!({"id": 0, "start": 0, "stop": 256, "n": "Panel"}), json!({"id": 1, "start": 256, "stop": 286, "n": "Strip"})];
    let mut segs = segments_from_wled(&live, &hw, &[], None);
    assert!(segs.iter().all(|s| s.matrix.is_none()));
    let layout = MatrixLayout { corner: "br".into(), ..MatrixLayout::new(16, 16) };
    segs[0].matrix = Some(layout.clone());
    let v = segs[0].to_value();
    assert_eq!(v["shape"], "matrix");
    assert_eq!(SegmentConfig::from_value(&v, 0).matrix, Some(layout.clone()));
    assert_eq!(segments_from_wled(&live, &hw, &segs, None)[0].matrix, Some(layout));
    // Another number of LEDs: no longer that matrix
    let shorter = [json!({"id": 0, "start": 0, "stop": 200, "n": "Panel"})];
    assert!(segments_from_wled(&shorter, &hw, &segs, None)[0].matrix.is_none());
    let mut d = DeviceConfig::new("10.0.0.9");
    d.segments = segs.clone();
    assert!(!only_matrices(&d));
    d.segments.truncate(1);
    assert!(only_matrices(&d));
}

#[test]
fn a_panel_wled_knows_as_2d_is_read_in_leds_and_written_in_rows() {
    let hw = [json!({"start": 0, "len": 256, "pin": [16], "type": 22}), json!({"start": 256, "len": 30, "pin": [2], "type": 22})];
    let live = [
        json!({"id": 0, "start": 0, "stop": 32, "startY": 0, "stopY": 8, "n": "Panel"}),
        json!({"id": 1, "start": 256, "stop": 286, "startY": 0, "stopY": 1, "n": "Strip"}),
    ];
    for info in [None, Some(json!({"leds": {"count": 286, "matrix": {"w": 32, "h": 8}}}))] {
        let segs = segments_from_wled(&live, &hw, &[], info.as_ref());
        assert_eq!((segs[0].start, segs[0].length, segs[1].start, segs[1].length), (0, 256, 256, 30));
        let m = segs[0].matrix.clone().unwrap();
        assert!(m.wled2d && m.w == 32 && m.h == 8 && segs[1].matrix.is_none());
        assert_eq!(wled_bounds(&segs[0]), vec![("start", 0), ("stop", 32), ("startY", 0), ("stopY", 8)]);
        assert_eq!(wled_bounds(&segs[1]), vec![("start", 256), ("stop", 286)]);
    }
}

#[test]
fn text_takes_the_biggest_size_that_fits() {
    let f = fit("180", 32, 8).unwrap();
    assert_eq!((f.font, f.sx), (Font::Classic, 1));
    assert!(fit("501", 16, 16).is_some());
    assert!(fit("ANNA LENA", 16, 16).is_none());
    for (w, h) in SIZES {
        for t in ["1", "26", "501", "T20", "BULL"] {
            if let Some(f) = fit(t, w as i32, h as i32) {
                assert!(f.width(t) <= w as i32 && f.height() <= h as i32);
            }
        }
    }
    assert_eq!(clean("  Jürgen \u{1F3AF} Łukasz "), "JÜRGEN  LUKASZ");
}

fn sample(show: Show, now: f64) -> Picture {
    let mut p = Picture::new(Arc::new(show), now);
    p.live = Arc::new(Live::example(&|i| if i == 0 { [0.0, 255.0, 100.0] } else { [255.0, 60.0, 0.0] }));
    p.mode = Mode::Turn;
    p
}

#[test]
fn every_show_draws_on_every_size() {
    for (id, _) in PRESETS {
        let show = preset(id);
        assert_eq!(show.clone().cleaned(), show, "{} has an unknown choice", id);
        assert_eq!(show.moments.len(), MOMENTS.len());
        for (w, h) in SIZES {
            for (moment, card) in &show.moments {
                let mut p = sample(show.clone(), 100.0);
                let secs = card.secs;
                p.push(Moment { text: p.live.fill(&card.text, &[]), color: WHITE, start: 100.0, priority: 2, card: card.clone(), darts: p.live.darts_at(), checkout: Vec::new() }, 100.0);
                let mut lit = 0;
                for i in 0..8 {
                    let f = p.draw(w, h, 100.0 + secs * i as f64 / 8.0);
                    assert_eq!(f.len() as i64, w * h * 3);
                    lit += f.iter().filter(|v| **v > 20).count();
                }
                assert!(lit > 0, "{} {} is dark on {}x{}", id, moment, w, h);
            }
        }
    }
    for (kind, _) in PAGES.iter().filter(|p| p.0 != "art") {
        for (w, h) in SIZES {
            let text = "GO {name}".to_string();
            let p = sample(Show { turn: vec![Page { kind: kind.to_string(), text, ..Page::default() }], ..preset("calm") }, 50.0);
            assert!((0..6).any(|i| p.draw(w, h, 50.0 + i as f64 * 0.4).iter().any(|v| *v > 20)), "{} is dark on {}x{}", kind, w, h);
        }
    }
}

#[test]
fn the_wiring_picture_tells_a_mirrored_matrix() {
    for (w, h) in [(8, 8), (16, 16), (32, 8), (8, 32), (32, 32), (64, 8)] {
        let mut p = sample(Show::default(), 0.0);
        p.wiring = 1;
        let f = p.draw(w, h, 0.0);
        // The arrow is red and the R green, on the right of it
        let xs = |sign: fn(&[u8]) -> bool| f.chunks(3).enumerate().filter(|(_, c)| sign(c)).map(|(i, _)| i as i64 % w).collect::<Vec<_>>();
        let red = xs(|c| c[0] > 20 && c[0] > 2 * c[1]);
        let green = xs(|c| c[1] > 20 && c[1] > c[0].saturating_mul(2) && c[1] > c[2]);
        assert!(!red.is_empty() && !green.is_empty() && red.iter().max() < green.iter().min(), "{}x{}", w, h);
    }
}

#[test]
fn brightness_limits_every_led() {
    let mut show = preset("arcade");
    show.turn = vec![Page { kind: "art".into(), bg: "rainbow".into(), ..Page::default() }];
    show.brightness = 10;
    let panel = Panel { layout: MatrixLayout::new(16, 16), picture: sample(show, 0.0) };
    assert!(panel.frame(3.0).iter().all(|v| *v <= 26));
}

fn hit(kind: DartEventType, total: i64) -> DartEvent {
    DartEvent { round_score: Some(total), segment_number: Some(20), ..DartEvent::new(kind) }
}

#[test]
fn a_dart_plays_the_most_special_moment_that_is_on() {
    use DartEventType::*;
    let mut show = preset("arcade");
    let id = |e: &DartEvent, n: usize, show: &Show| hit_card(e, n, show).map(|c| c.0);
    assert_eq!(id(&hit(Triple, 60), 1, &show).as_deref(), Some("triple"));
    assert_eq!(id(&hit(Triple, 120), 2, &show).as_deref(), Some("ton"));
    assert_eq!(id(&hit(Single, 140), 3, &show).as_deref(), Some("ton40"));
    assert_eq!(id(&hit(Score180, 180), 3, &show).as_deref(), Some("s180"));
    assert_eq!(id(&hit(Single, 26), 3, &show).as_deref(), Some("s26"));
    assert_eq!(id(&hit(Single, 26), 2, &show).as_deref(), Some("single"));
    show.moments.get_mut("s180").unwrap().on = false;
    assert_eq!(id(&hit(Score180, 180), 3, &show).as_deref(), Some("ton40"));
    show.scores.push(ScoreRule { score: 26, card: Card { text: "BREAKFAST".into(), ..Card::default() } });
    assert_eq!(id(&hit(Single, 26), 3, &show).as_deref(), Some("own"));
    let miss = DartEvent { segment_number: Some(0), ..hit(Bust, 0) };
    assert_eq!(id(&miss, 1, &show).as_deref(), Some("miss"));
    assert_eq!(id(&hit(Bust, 60), 2, &show).as_deref(), Some("bust"));
    assert_eq!((dart_name("S20").as_str(), dart_name("T19").as_str(), dart_name("MISS").as_str(), dart_name("SB").as_str()), ("20", "T19", "0", "25"));
}

#[test]
fn big_moments_play_out_and_small_ones_give_way() {
    let now = 10.0;
    let m = |priority: u8, secs: f64, text: &str| Moment { card: Card { secs, ..Card::default() }, text: text.into(), color: WHITE, start: now, priority, darts: Vec::new(), checkout: Vec::new() };
    let shown = |p: &Picture, t: f64| p.moments.iter().find(|m| m.start <= t && t < m.end()).map(|m| m.text.clone());
    let mut p = sample(preset("arcade"), 0.0);
    p.push(m(0, 1.0, "20"), now);
    p.push(m(0, 1.0, "5"), now);
    assert_eq!((p.moments.len(), shown(&p, now)), (1, Some("5".into())));
    p.push(m(3, 5.0, "180"), now);
    p.push(m(1, 2.0, "ANNA"), now); // the next player's name does not cut the 180 short
    assert_eq!(shown(&p, now + 1.0), Some("180".into()));
    p.push(m(2, 2.0, "BUST"), now);
    assert_eq!((shown(&p, now + 1.0), shown(&p, now + 5.5)), (Some("180".into()), Some("BUST".into())));
    p.push(m(5, 8.0, "WINNER"), now); // a win never waits
    assert_eq!((p.moments.len(), shown(&p, now + 1.0)), (1, Some("WINNER".into())));
}

#[test]
fn every_look_is_whole_and_every_act_is_drawn() {
    for (id, ..) in MOMENTS {
        assert!(looks(id).len() >= 3, "{}", id);
        for (name, card) in looks(id).into_iter().chain(looks("own")) {
            let mut show = preset("darts");
            show.moments.insert(id.into(), card.clone());
            assert_eq!(show.cleaned().moments[id], card, "{} / {} has an unknown choice", id, name);
        }
    }
    // Off the board, thin and tiny panels, and more or fewer darts than three
    let sets: [Vec<(String, Option<(f32, f32)>)>; 4] =
        [vec![], vec![("M20".into(), Some((1.6, -0.9)))], vec![("T20".into(), None); 5], vec![("BULL".into(), Some((0.0, 0.0)))]];
    // The curtain opens over the finished picture: every_show_draws_on_every_size has it
    for (act, _, secs) in ACTS.iter().filter(|a| a.2 > 0.0 && a.0 != "curtain") {
        for (w, h) in SIZES.into_iter().chain([(5, 5), (1, 60), (60, 1)]) {
            for darts in &sets {
                let mut lit = 0;
                for i in 0..12 {
                    let mut c = Canvas::new(w as i32, h as i32);
                    let m = Moment { text: String::new(), color: WHITE, start: 0.0, priority: 0, card: Card::default(), darts: darts.clone(), checkout: vec!["D20".into()] };
                    super::acts::play(&mut c, act, i as f32 / 12.0, &m);
                    assert!(c.px.iter().flatten().all(|v| v.is_finite()), "{} {}", act, secs);
                    lit += c.px.iter().flatten().filter(|v| **v > 20.0).count();
                }
                assert!(lit > 0 || h < 7, "{} is dark on {}x{}", act, w, h);
            }
        }
    }
}

#[test]
fn a_bull_off_ends_the_game_on() {
    let show = preset("arcade");
    let mut p = sample(show.clone(), 0.0);
    let moment = |id: &str| Moment { text: String::new(), color: WHITE, start: 0.0, priority: 3, card: show.moments[id].clone(), darts: Vec::new(), checkout: Vec::new() };
    p.push(moment("game_start"), 0.0);
    p.drop_opening();
    p.push(moment("bull_off"), 0.5);
    assert_eq!(p.moments.len(), 1);
    assert_eq!((p.moments[0].start, &p.moments[0].card), (0.5, &show.moments["bull_off"]));
}

#[test]
fn live_data_comes_from_the_scoreboard() {
    let mut b = crate::studio::demo_scoreboard();
    let live = Live::from_scoreboard(&b, &|_, _| WHITE);
    assert_eq!((live.active, live.me().unwrap().score, live.base), (0, Some(367), 501));
    // The last visit was the other player's
    assert!(live.darts.is_empty() && live.points == 0);
    b["active"] = json!(1);
    b["turn"]["throws"] = json!([{"label": "T20", "x": 0.0, "y": 0.6}]);
    let live = Live::from_scoreboard(&b, &|_, _| WHITE);
    assert_eq!((live.darts.len(), live.points), (1, 140));
    assert_eq!(live.fill("{name}: {score} {average}", &[]), "Player Two: 401 101.7");
    // The score counts down to the new one
    let mut p = sample(preset("calm"), 0.0);
    let mut next = (*p.live).clone();
    next.players[0].score = Some(61);
    p.set_live(Arc::new(next), 5.0);
    assert_eq!(p.roll, (121, 5.0));
}

#[test]
fn unreadable_settings_fall_back() {
    let s = Show::from_value(&json!({"brightness": 900, "turn": [{"kind": "nope", "secs": 0}], "idle": [{"kind": "score"}],
        "moments": {"s180": {"on": false, "bg": "??", "color": "red"}, "bogus": {}}, "scores": [{"score": 999, "card": {}}]})).unwrap();
    assert_eq!((s.brightness, s.turn[0].kind.as_str(), s.turn[0].secs, s.idle[0].kind.as_str()), (100, "auto", 1.0, "clock"));
    let c = &s.moments["s180"];
    assert_eq!((c.on, c.bg.as_str(), c.color.as_str()), (false, "none", "player"));
    assert!(s.moments.len() == MOMENTS.len() && s.scores.is_empty());
    assert!(Show::from_value(&json!([1])).is_none());
}
