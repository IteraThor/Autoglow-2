//! Finished animations to pick from on the Matrix page: a few for every moment, words and all

use super::show::{card, Card};

pub type Look = (&'static str, Card);

fn look(name: &'static str, act: &str, icon: &str, bg: &str, text: &str, motion: &str, color: &str, secs: f64) -> Look {
    (name, card(bg, icon, act, text, motion, color, secs))
}

pub fn looks(moment: &str) -> Vec<Look> {
    let gold = "#ffc400";
    let red = "#ef4444";
    let green = "#22c55e";
    let grey = "#94a3b8";
    let me = "player";
    match moment {
        "game_start" => vec![
            look("Walk-on", "walkon", "none", "scan", "GAME ON", "pop", me, 5.5),
            look("3-2-1", "countdown", "target", "warp", "GAME ON", "pop", "#22d3ee", 4.5),
            look("Board spins", "spin", "none", "none", "GAME ON", "drop", me, 4.0),
            look("Darts collide", "clash", "none", "none", "{name} VS {opponent}", "scroll", me, 5.5),
            look("Crowd goes wild", "crowd", "none", "none", "GAME ON", "wave", me, 5.0),
            look("Flying dart", "flight", "dart", "none", "GAME ON", "pop", me, 3.5),
            look("Raining darts", "rain", "none", "none", "GAME ON", "drop", me, 4.0),
            look("Beer is poured", "pint", "beer", "none", "CHEERS", "wave", gold, 5.0),
            look("Just the words", "none", "none", "none", "GAME ON", "pop", "#ffffff", 2.5),
        ],
        "bull_off" => vec![
            look("Closest to the bull", "closest", "none", "none", "BULL", "pop", red, 4.5),
            look("Into the bull", "bullrush", "none", "none", "BULL", "pop", red, 4.0),
            look("Darts collide", "clash", "target", "none", "BULL", "drop", red, 4.0),
            look("Target", "none", "target", "none", "BULL", "wave", red, 4.0),
        ],
        "turn" => vec![
            look("Name runs through", "none", "none", "scan", "{name}", "scroll", me, 1.8),
            look("Player throws", "thrower", "none", "none", "{name}", "pop", me, 3.4),
            look("Flying dart", "flight", "none", "none", "{name}", "drop", me, 2.4),
            look("Walk-on", "walkon", "none", "none", "{name}", "pop", me, 4.5),
            look("Dart and name", "none", "dart", "none", "{name}", "still", me, 2.0),
            look("Curtain", "curtain", "none", "none", "{name}", "still", me, 2.0),
            look("Score left", "none", "none", "none", "{score}", "pop", me, 1.5),
        ],
        "finish" => vec![
            look("Way to finish", "route", "none", "none", "{checkout}", "scroll", me, 5.0),
            look("Heartbeat", "heartbeat", "none", "none", "{checkout}", "scroll", red, 5.0),
            look("Target", "none", "target", "none", "{checkout}", "scroll", green, 2.5),
            look("Just the words", "none", "none", "none", "{checkout}", "still", green, 2.0),
        ],
        "takeout" => vec![
            look("Darts are pulled", "pull", "none", "none", "{total}", "count", me, 4.2),
            look("Hand", "none", "hand", "none", "{total}", "count", me, 2.5),
            look("Tally marks", "tally", "none", "none", "{total}", "pop", me, 3.4),
            look("Just the words", "none", "none", "none", "{total}", "count", me, 2.0),
        ],
        "leg_won" => vec![
            look("Crowd goes wild", "crowd", "crown", "fireworks", "{name}", "scroll", me, 7.0),
            look("Tally marks", "tally", "none", "none", "{legs}", "pop", me, 4.5),
            look("Zoom to the dart", "landed", "none", "fireworks", "GAME SHOT", "scroll", me, 6.5),
            look("Beer is poured", "pint", "beer", "none", "{name}", "scroll", gold, 6.0),
            look("Crown", "curtain", "crown", "fireworks", "{name} WINS THE LEG", "scroll", me, 6.5),
            look("Raining darts", "rain", "crown", "none", "{name}", "scroll", me, 6.0),
        ],
        "match_won" => vec![
            look("Crowd goes wild", "crowd", "trophy", "fireworks", "{name} WINS", "scroll", gold, 11.0),
            look("Walk-on", "walkon", "trophy", "confetti", "{name} WINS", "scroll", gold, 11.0),
            look("Raining darts", "rain", "trophy", "fireworks", "{name} WINS", "scroll", gold, 10.0),
            look("Rocket", "rocket", "trophy", "fireworks", "{name} WINS", "scroll", gold, 10.0),
            look("Beer is poured", "pint", "beer", "confetti", "CHEERS {name}", "scroll", gold, 11.0),
        ],
        "single" | "double" | "triple" => {
            let c = match moment {
                "double" => green,
                "triple" => "#f97316",
                _ => me,
            };
            vec![
                look("Zoom to the dart", "landed", "none", "none", "{dart}", "pop", c, 3.0),
                look("Field lights up", "segment", "none", "none", "{dart}", "pop", c, 2.4),
                look("Flying dart", "flight", "none", "none", "{dart}", "still", c, 2.0),
                look("Player throws", "thrower", "none", "none", "{dart}", "pop", c, 3.2),
                look("Balloon pops", "balloon", "none", "none", "{dart}", "pop", c, 2.6),
                look("Shockwave", "none", "none", "shockwave", "{dart}", "pop", c, 1.3),
                look("Just the words", "none", "none", "none", "{dart}", "pop", c, 1.0),
            ]
        }
        "bull" => vec![
            look("Into the bull", "bullrush", "none", "shockwave", "{dart}", "pop", red, 3.4),
            look("Zoom to the dart", "landed", "none", "none", "{dart}", "pop", red, 3.2),
            look("Balloon pops", "balloon", "none", "none", "{dart}", "pop", red, 2.8),
            look("Dart hits the board", "dart", "none", "shockwave", "{dart}", "pop", red, 2.4),
            look("Robin Hood", "robin", "target", "none", "{dart}", "pop", red, 3.4),
            look("Just the words", "none", "target", "none", "{dart}", "pop", red, 1.6),
        ],
        "miss" => vec![
            look("Into the wall", "wallhit", "none", "none", "MISS", "shake", red, 2.8),
            look("Bounce-out", "bounce", "none", "none", "0", "drop", grey, 2.8),
            look("Zoom to the dart", "landed", "none", "none", "0", "drop", grey, 3.0),
            look("Sad", "none", "sad", "none", "OOPS", "shake", "#3b82f6", 1.8),
            look("Wall", "none", "wall", "none", "0", "shake", grey, 1.2),
        ],
        "bust" => vec![
            look("Board breaks", "crack", "none", "none", "BUST", "shake", red, 3.8),
            look("Bounce-out", "bounce", "none", "none", "BUST", "drop", red, 3.4),
            look("Into the wall", "wallhit", "cross", "none", "BUST", "shake", red, 3.2),
            look("Bomb", "none", "bomb", "none", "BUST", "shake", red, 2.5),
            look("Skull", "none", "skull", "none", "BUST", "shake", red, 2.8),
        ],
        "s26" => vec![
            look("Breakfast", "none", "coffee", "none", "26", "wave", "#d97706", 2.8),
            look("Three darts land", "three", "coffee", "none", "26", "wave", "#d97706", 4.4),
            look("Bed and breakfast", "none", "bed", "none", "BED AND BREAKFAST", "scroll", "#d97706", 4.5),
            look("Sad", "none", "sad", "none", "26", "shake", "#3b82f6", 2.5),
        ],
        "s60" | "ton" | "ton40" | "own" => {
            let c = match moment {
                "ton" => "#f97316",
                "ton40" => "#a855f7",
                "own" => gold,
                _ => me,
            };
            vec![
                look("Three darts land", "three", "none", "none", "{total}", "count", c, 4.4),
                look("Crowd goes wild", "crowd", "none", "none", "{total}", "pop", c, 4.4),
                look("Raining darts", "rain", "none", "none", "{total}", "drop", c, 4.0),
                look("Robin Hood", "robin", "none", "none", "{total}", "pop", c, 4.0),
                look("Fire", "none", "none", "fire", "{total}", "count", c, 2.6),
                look("Rocket", "rocket", "none", "fire", "{total}", "count", c, 3.5),
                look("Meteor", "meteor", "none", "lightning", "{total}", "pop", c, 4.0),
                look("Beer is poured", "pint", "beer", "none", "{total}", "wave", gold, 4.6),
                look("Just the words", "none", "none", "none", "{total}", "count", c, 2.0),
            ]
        }
        "s180" => vec![
            look("Three darts land", "three", "none", "fireworks", "180", "slots", gold, 8.0),
            look("Crowd goes wild", "crowd", "none", "fireworks", "ONE HUNDRED AND EIGHTY", "scroll", gold, 9.0),
            look("Robin Hood", "robin", "none", "shockwave", "180", "rainbow", gold, 6.0),
            look("Raining darts", "rain", "none", "confetti", "180", "rainbow", gold, 6.5),
            look("Slot machine", "none", "none", "fireworks", "180", "slots", gold, 6.0),
            look("Beer is poured", "pint", "beer", "none", "180", "wave", gold, 6.5),
        ],
        "madhouse" => vec![
            look("Field lights up", "segment", "none", "none", "D1", "shake", "#a855f7", 2.8),
            look("Heartbeat", "heartbeat", "ghost", "none", "D1", "shake", "#a855f7", 4.0),
            look("Ghost", "none", "ghost", "lightning", "D1", "shake", "#a855f7", 2.2),
        ],
        _ => Vec::new(),
    }
}
