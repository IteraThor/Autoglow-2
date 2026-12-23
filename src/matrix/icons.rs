//! 8x8 pictures with two frames each, drawn bigger on bigger panels. '1' is the moment's colour.

use super::canvas::{Canvas, Rgb};

/// id, name, frame 1, frame 2 ("" = the same)
pub const ICONS: [(&str, &str, &str, &str); 23] = [
    ("none", "None", "", ""),
    ("target", "Target", "..rrrr..|.rwwwwr.|rwrrrrwr|rwrwwrwr|rwrwwrwr|rwrrrrwr|.rwwwwr.|..rrrr..", "..rrrr..|.rwwwwr.|rwrrrrwr|rwryyrwr|rwryyrwr|rwrrrrwr|.rwwwwr.|..rrrr.."),
    ("dart", "Dart", "......11|.....111|.1..111.|..1sn1..|...ss...|..ss1...|.s...1..|s.......", ".......1|......11|..1..11.|...1sn1.|....ss..|...ss1..|..s...1.|.s......"),
    ("trophy", "Trophy", "yyyyyyyy|y.yyyy.y|y.ywyy.y|.yyyyyy.|..yyyy..|...yy...|...yy...|..oooo..", "yyyyyyyy|y.yyyw.y|y.yyyy.y|.yyyyyy.|..yyyy..|...yy...|...yy...|..oooo.."),
    ("crown", "Crown", "........|y..yy..y|y..yy..y|yy.yy.yy|yyyyyyyy|yryybyyr|yyyyyyyy|........", "w..yy..w|y..yy..y|y..yy..y|yy.yy.yy|yyyyyyyy|ybyyryyb|yyyyyyyy|........"),
    ("star", "Star", "...yy...|...yy...|yyyyyyyy|.yyyyyy.|..yyyy..|.yyyyyy.|.yy..yy.|y......y", "...ww...|...yy...|wyyyyyyw|.yyyyyy.|..yyyy..|.yyyyyy.|.yy..yy.|w......w"),
    ("flame", "Flame", "...r....|..rr....|..rrr.r.|.rroorr.|.rooorr.|rrooyorr|.royyor.|..rooo..", "....r...|....rr..|.r.rrr..|.rroorr.|.rrooor.|rroyoorr|.royyor.|..ooor.."),
    ("bomb", "Bomb", "......y.|....ss..|...s....|..kkkk..|.kkwkkk.|.kwkkkk.|.kkkkkk.|..kkkk..", ".....yoy|....ss.y|...s....|..kkkk..|.kkwkkk.|.kwkkkk.|.kkkkkk.|..kkkk.."),
    ("rocket", "Rocket", "...ww...|..wwww..|..wbbw..|..wwww..|..wwww..|.rwwwwr.|.r.oo.r.|...yy...", "...ww...|..wwww..|..wbbw..|..wwww..|..wwww..|.rwwwwr.|.r.yy.r.|...oo..."),
    ("bolt", "Lightning", "....yyy.|...yyy..|..yyy...|.yyyyyy.|....yy..|...yy...|..yy....|..y.....", "....www.|...wyy..|..wyy...|.wyyyyy.|....yy..|...wy...|..wy....|..w....."),
    ("skull", "Skull", ".wwwwww.|wwwwwwww|wkkwwkkw|wkrwwrkw|wwwkkwww|.wwwwww.|.wkwkww.|.w.w.ww.", ".wwwwww.|wwwwwwww|wkkwwkkw|wkkwwkkw|wwwkkwww|.wwwwww.|........|.wkwkww."),
    ("cross", "Cross", "rr....rr|rrr..rrr|.rrrrrr.|..rrrr..|..rrrr..|.rrrrrr.|rrr..rrr|rr....rr", ""),
    ("wall", "Wall", "rrrsrrrs|rrrsrrrs|ssssssss|rsrrrsrr|rsrrrsrr|ssssssss|rrrsrrrs|rrrsrrrs", ""),
    ("ghost", "Ghost", "..1111..|.111111.|1ww11ww1|1wb11wb1|11111111|11111111|11111111|1.11.11.", "..1111..|.111111.|1ww11ww1|1bw11bw1|11111111|11111111|11111111|.11.11.1"),
    ("invader", "Invader", "..1..1..|...11...|.111111.|11.11.11|11111111|1.1111.1|1.1..1.1|...11...", "1.1..1.1|1..11..1|11111111|11.11.11|11111111|.111111.|..1..1..|.1....1."),
    ("smile", "Smile", "..yyyy..|.yyyyyy.|yykyykyy|yyyyyyyy|ykyyyyky|yykkkkyy|.yyyyyy.|..yyyy..", "..yyyy..|.yyyyyy.|yyyyykyy|yykyyyyy|ykyyyyky|yykkkkyy|.yyyyyy.|..yyyy.."),
    ("sad", "Sad", "..bbbb..|.bbbbbb.|bbwbbwbb|bbbbbbbb|bbwwwwbb|bwbbbbwb|.bbbbbb.|..bbbb..", "..bbbb..|.bbbbbb.|bbwbbwbb|bbcbbbbb|bbwwwwbb|bwbbbbwb|.bbbbbb.|..bbbb.."),
    ("heart", "Heart", ".rr..rr.|rrrrrrrr|rwrrrrrr|rrrrrrrr|rrrrrrrr|.rrrrrr.|..rrrr..|...rr...", "........|.rr..rr.|.rwrrrr.|.rrrrrr.|.rrrrrr.|..rrrr..|...rr...|........"),
    ("hand", "Hand", "..n.n...|..n.n.n.|n.n.n.n.|n.n.n.n.|nnnnnnn.|nnnnnnn.|.nnnnn..|..nnn...", "........|..n.n...|..n.n.n.|n.n.n.n.|n.n.n.n.|nnnnnnn.|nnnnnnn.|.nnnnn.."),
    ("coffee", "Breakfast", "..s..s..|...s..s.|........|wwwwwww.|wnnnnnww|wwwwwwww|.wwwww..|sssssss.", "...s..s.|..s..s..|........|wwwwwww.|wnnnnnww|wwwwwwww|.wwwww..|sssssss."),
    ("beer", "Beer", ".wwwww..|wwwwwww.|wyyyyyww|.yywyy.w|.yyyyy.w|.yyywyww|.yyyyy..|.yyyyy..", ".wwwww..|wwwwwww.|wyyyyyww|.yyyyy.w|.ywyyy.w|.yyyyyww|.yywyy..|.yyyyy.."),
    ("bed", "Bed", "........|n.......|n......n|nwwbbbbn|nwwbbbbn|nnnnnnnn|n......n|........", "......s.|n....s..|n......n|nwwbbbbn|nwwbbbbn|nnnnnnnn|n......n|........"),
    ("fish", "Fish", "........|..ooo..o|.owooooo|ookooowo|oooooooo|.owoooo.|..ooo..o|........", "........|..ooo...|.owoooo.|ookooooo|ooooooow|.owooooo|..ooo...|........"),
];

fn colour(ch: u8, own: Rgb) -> Option<Rgb> {
    Some(match ch {
        b'1' => own,
        b'r' => [240.0, 20.0, 25.0],
        b'g' => [0.0, 200.0, 70.0],
        b'b' => [30.0, 90.0, 255.0],
        b'c' => [90.0, 220.0, 255.0],
        b'y' => [255.0, 195.0, 0.0],
        b'o' => [255.0, 105.0, 0.0],
        b'w' => [235.0, 235.0, 235.0],
        b's' => [95.0, 100.0, 115.0],
        b'n' => [190.0, 105.0, 50.0],
        b'k' => [35.0, 38.0, 55.0],
        _ => return None,
    })
}

pub fn draw(id: &str, c: &mut Canvas, x: i32, y: i32, k: i32, t: f32, own: Rgb) {
    let Some((_, _, a, b)) = ICONS.iter().find(|i| i.0 == id) else { return };
    let frame = if (t * 3.0) as i64 % 2 == 1 && !b.is_empty() { b } else { a };
    sprite(frame, c, x, y, k, own);
}

/// Rows of signs, split by "|"
pub fn sprite(frame: &str, c: &mut Canvas, x: i32, y: i32, k: i32, own: Rgb) {
    for (ry, row) in frame.split('|').enumerate() {
        for (rx, ch) in row.bytes().enumerate() {
            if let Some(col) = colour(ch, own) {
                for oy in 0..k {
                    for ox in 0..k {
                        c.set(x + rx as i32 * k + ox, y + ry as i32 * k + oy, col);
                    }
                }
            }
        }
    }
}
