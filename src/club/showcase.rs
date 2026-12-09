//! Club Stats (/club/live): everything the TV's scenes show, in one answer, worked out on the club PC
//! from every recorded game. Members who have not played for a while (Query::inactive_days) are left
//! out of everything but the club records, which stay as they were set. The fun stats and the heat
//! maps need every dart, which games keep since v0.47.0; older games simply don't add to them.

use super::coach;
use super::stats::{period_rows, Dart, Game, GamePlayer};
use crate::club_screen::{PERIODS, POTM_STATS};
use chrono::{Datelike, Local, NaiveDate, TimeZone, Timelike};
use serde_json::{json, Map, Value};
use std::cmp::Ordering;
use std::collections::BTreeMap;

const DAY: i64 = 86_400;
/// A record this young is NEW
const NEW_DAYS: i64 = 7;
/// A milestone reached this recently is shown as just done
const RECENT_DAYS: i64 = 14;
/// Heat maps: cells per side, over the board up to just past the double ring (1.0)
const HEAT_N: i64 = 44;
const HEAT_R: f64 = 1.1;
const LEADER_ROWS: usize = 10;
const FUN_ROWS: usize = 5;
const FORM_GAMES: usize = 10;
const MAX_MILESTONES: usize = 10;
/// Stats that need min_games games to count
const RATE_STATS: [&str; 6] = ["average", "first9", "checkout_pct", "win_pct", "treble_pct", "double_pct"];
const GAME_TARGETS: [i64; 7] = [10, 25, 50, 100, 250, 500, 1000];
const T180_TARGETS: [i64; 6] = [10, 25, 50, 100, 250, 500];
const DART_TARGETS: [i64; 8] = [1_000, 5_000, 10_000, 25_000, 50_000, 100_000, 250_000, 500_000];

/// What the TV asks for: its settings that change the numbers (web/studio/js/club.js sends them)
#[derive(Clone, Debug, PartialEq)]
pub struct Query {
    pub inactive_days: i64,
    pub min_games: usize,
    pub leaders: String,
    pub potm: String,
    pub potm_stat: String,
    pub spotlight: String,
    pub records: String,
    pub rivalry: String,
    pub rivalry_mode: String,
    pub fire: String,
    pub counters: String,
    pub heat: String,
    pub fun: String,
    pub results: usize,
}

impl Query {
    /// From the address's parameters; anything unknown takes its default
    pub fn from(get: impl Fn(&str) -> String) -> Query {
        let pick = |k: &str, allowed: &[&str], d: &str| {
            let v = get(k);
            if allowed.contains(&v.as_str()) { v } else { d.to_string() }
        };
        let int = |k: &str, lo: i64, hi: i64, d: i64| get(k).trim().parse::<i64>().map(|v| v.clamp(lo, hi)).unwrap_or(d);
        Query {
            inactive_days: int("inactive", 0, 366, 28),
            min_games: int("min", 1, 10, 3) as usize,
            leaders: pick("lp", &PERIODS, "month"),
            potm: pick("pp", &["month", "last_month"], "month"),
            potm_stat: pick("ps", &POTM_STATS, "average"),
            spotlight: pick("sp", &PERIODS, "season"),
            records: pick("rp", &["season", "all"], "all"),
            rivalry: pick("vp", &["month", "season", "all"], "all"),
            rivalry_mode: pick("vm", &["most", "closest"], "most"),
            fire: pick("fp", &["week", "month"], "week"),
            counters: pick("cp", &PERIODS, "month"),
            heat: pick("hp", &PERIODS, "month"),
            fun: pick("np", &PERIODS, "month"),
            results: int("rn", 1, 12, 6) as usize,
        }
    }

    /// The same as address parameters (a board asks the club PC with these)
    pub fn to_query(&self) -> String {
        format!(
            "inactive={}&min={}&lp={}&pp={}&ps={}&sp={}&rp={}&vp={}&vm={}&fp={}&cp={}&hp={}&np={}&rn={}",
            self.inactive_days, self.min_games, self.leaders, self.potm, self.potm_stat, self.spotlight, self.records, self.rivalry, self.rivalry_mode,
            self.fire, self.counters, self.heat, self.fun, self.results
        )
    }
}

// ---------------------------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------------------------

fn local_date(ts: i64) -> NaiveDate {
    Local.timestamp_opt(ts, 0).single().map(|t| t.date_naive()).unwrap_or_default()
}

fn start_of(d: NaiveDate) -> i64 {
    d.and_hms_opt(0, 0, 0).and_then(|t| Local.from_local_datetime(&t).earliest()).map_or(0, |t| t.timestamp())
}

/// The start of a period that ends now: today, this week (from Monday), month, season (year) or all
pub fn period_from(period: &str, now: i64) -> i64 {
    let d = local_date(now);
    match period {
        "today" => start_of(d),
        "week" => start_of(d.checked_sub_days(chrono::Days::new(d.weekday().num_days_from_monday() as u64)).unwrap_or(d)),
        "month" => start_of(d.with_day(1).unwrap_or(d)),
        "season" => start_of(d.with_ordinal(1).unwrap_or(d)),
        _ => 0,
    }
}

/// Last calendar month: [its first day, this month's first day)
fn last_month(now: i64) -> (i64, i64) {
    let first = local_date(now).with_day(1).unwrap_or_default();
    let prev = first.checked_sub_days(chrono::Days::new(1)).and_then(|d| d.with_day(1)).unwrap_or(first);
    (start_of(prev), start_of(first))
}

/// Minutes after 06:00 local time, so a game at half past midnight is later than one at eleven
fn owl_minutes(ts: i64) -> i64 {
    let t = Local.timestamp_opt(ts, 0).single().map(|t| t.time()).unwrap_or_default();
    (t.hour() as i64 * 60 + t.minute() as i64 + 18 * 60) % (24 * 60)
}

// ---------------------------------------------------------------------------------------------
// Who is shown
// ---------------------------------------------------------------------------------------------

struct Ctx<'a> {
    all: &'a [Game],
    /// The same games, oldest first
    games: Vec<&'a Game>,
    members: &'a BTreeMap<String, String>,
    /// When each member last played (any game)
    last: BTreeMap<String, i64>,
    now: i64,
    q: &'a Query,
}

impl<'a> Ctx<'a> {
    fn new(all: &'a [Game], members: &'a BTreeMap<String, String>, q: &'a Query, now: i64) -> Ctx<'a> {
        let mut games: Vec<&Game> = all.iter().collect();
        games.sort_by_key(|g| g.at);
        let mut last: BTreeMap<String, i64> = BTreeMap::new();
        for g in &games {
            for p in g.players.iter().filter(|p| members.contains_key(&p.member)) {
                let e = last.entry(p.member.clone()).or_insert(0);
                *e = (*e).max(g.at);
            }
        }
        Ctx { all, games, members, last, now, q }
    }

    /// A member who has played lately (or anyone who ever played, when nobody is hidden)
    fn active(&self, member: &str) -> bool {
        self.last.get(member).is_some_and(|&t| self.q.inactive_days == 0 || self.now - t <= self.q.inactive_days * DAY)
    }

    fn name(&self, member: &str) -> String {
        self.members.get(member).cloned().unwrap_or_default()
    }

    fn who(&self, member: &str) -> Value {
        json!({"member": member, "name": self.name(member)})
    }
}

fn is_member(c: &Ctx, p: &GamePlayer) -> bool {
    c.members.contains_key(&p.member)
}

/// A game a club member played in: only those count on Club Stats, so deleting every player empties it
fn has_member(c: &Ctx, g: &Game) -> bool {
    g.players.iter().any(|p| is_member(c, p))
}

/// A player's name in a result: the member's name, else the name Autodarts showed
fn shown_name(c: &Ctx, p: &GamePlayer) -> String {
    c.members.get(&p.member).cloned().unwrap_or_else(|| p.name.clone())
}

fn r1(x: f64) -> f64 {
    (x * 10.0).round() / 10.0
}

// ---------------------------------------------------------------------------------------------
// Heat maps
// ---------------------------------------------------------------------------------------------

#[derive(Default)]
struct Heat {
    cells: BTreeMap<(i64, i64), u32>,
    n: u32,
}

impl Heat {
    fn add(&mut self, d: &Dart) {
        let Some((x, y)) = super::coach::spot(d) else { return };
        if x.abs() > HEAT_R || y.abs() > HEAT_R {
            return;
        }
        let cell = |v: f64| (((v + HEAT_R) / (2.0 * HEAT_R)) * HEAT_N as f64).floor().clamp(0.0, (HEAT_N - 1) as f64) as i64;
        *self.cells.entry((cell(x), cell(y))).or_default() += 1;
        self.n += 1;
    }

    /// size: cells per side; r: the half width in board radii; bins: [column, row, darts], row 0 at the bottom
    fn json(&self) -> Value {
        json!({"size": HEAT_N, "r": HEAT_R, "n": self.n, "bins": self.cells.iter().map(|((i, j), n)| json!([i, j, n])).collect::<Vec<_>>()})
    }
}

/// A field's name: T20, D16, S5, Bull (50), 25, Miss
fn field(d: &Dart) -> String {
    match (d.n, d.m) {
        (_, 0) | (0, _) => "Miss".into(),
        (25, 2) => "Bull".into(),
        (25, _) => "25".into(),
        (n, 3) => format!("T{}", n),
        (n, 2) => format!("D{}", n),
        (n, _) => format!("S{}", n),
    }
}

fn dart_json(d: &Dart) -> Value {
    json!({"x": d.x, "y": d.y, "n": d.n, "m": d.m})
}

// ---------------------------------------------------------------------------------------------
// Fun stats, from every dart
// ---------------------------------------------------------------------------------------------

#[derive(Default)]
struct Fun {
    counts: BTreeMap<&'static str, i64>,
    /// The latest visit that made a count: (when, its darts)
    examples: BTreeMap<&'static str, (i64, Vec<Dart>)>,
    /// (minutes after 06:00, when) of the latest game of the day
    owl: Option<(i64, i64)>,
}

impl Fun {
    fn bump(&mut self, key: &'static str, by: i64) {
        *self.counts.entry(key).or_default() += by;
    }
    fn most(&mut self, key: &'static str, v: i64) {
        let e = self.counts.entry(key).or_default();
        *e = (*e).max(v);
    }
    fn get(&self, key: &str) -> i64 {
        self.counts.get(key).copied().unwrap_or(0)
    }
    fn example(&mut self, key: &'static str, at: i64, darts: &[&Dart]) {
        if self.examples.get(key).is_none_or(|(t, _)| at >= *t) {
            self.examples.insert(key, (at, darts.iter().map(|d| (*d).clone()).collect()));
        }
    }
}

/// A dart thrown with a one-dart finish on a double left (double out)
fn at_double(d: &Dart) -> bool {
    d.r == 50 || (d.r >= 2 && d.r <= 40 && d.r % 2 == 0)
}

/// One player's darts in one game added to their fun numbers
fn fun_game(f: &mut Fun, g: &Game, p: &GamePlayer) {
    if p.throws.is_empty() {
        return;
    }
    let double_out = g.out_mode.eq_ignore_ascii_case("double");
    let mut visits: BTreeMap<(i64, i64), Vec<&Dart>> = BTreeMap::new();
    let mut leg_darts: BTreeMap<i64, i64> = BTreeMap::new();
    let mut leg_doubles: BTreeMap<i64, i64> = BTreeMap::new();
    let mut legs_won: Vec<i64> = Vec::new();
    for d in &p.throws {
        visits.entry((d.l, d.v)).or_default().push(d);
        *leg_darts.entry(d.l).or_default() += 1;
        if d.m == 0 || d.n == 0 {
            f.bump("offboard", 1);
        }
        if d.m == 1 && (d.n == 1 || d.n == 5) {
            f.bump("neighbours", 1);
        }
        if d.n == 25 && d.m == 2 {
            f.bump("bullseye", 1);
        }
        if g.is_x01() && d.r > 0 && !d.b && d.r == d.points() {
            legs_won.push(d.l);
            if double_out && d.r == 2 && d.n == 1 && d.m == 2 {
                f.bump("madhouse", 1);
            }
        }
        if g.is_x01() && double_out && at_double(d) {
            *leg_doubles.entry(d.l).or_default() += 1;
        }
    }
    for darts in visits.values() {
        if darts.iter().any(|d| d.b) {
            f.bump("busts", 1);
        }
        if darts.len() != 3 {
            continue;
        }
        let sum: i64 = darts.iter().map(|d| d.points()).sum();
        if sum == 26 {
            f.bump("bnb", 1);
            f.example("bnb", g.at, darts);
        }
        if sum == 45 {
            f.bump("bagnuts", 1);
            f.example("bagnuts", g.at, darts);
        }
        let n = darts[0].n;
        let same_number = darts.iter().all(|d| d.n == n);
        let mut ms: Vec<i64> = darts.iter().map(|d| d.m).collect();
        ms.sort();
        if same_number && (1..=20).contains(&n) && ms == [1, 2, 3] {
            f.bump("shanghai", 1);
            f.example("shanghai", g.at, darts);
        }
        // Three in a bed: all three in the same double or treble (three single 20s are just a visit)
        if same_number && n > 0 && darts[0].m >= 2 && darts.iter().all(|d| d.m == darts[0].m) {
            f.bump("bed", 1);
            f.example("bed", g.at, darts);
        }
    }
    for l in legs_won {
        f.most("marathon", leg_darts.get(&l).copied().unwrap_or(0));
    }
    if let Some(m) = leg_doubles.values().max() {
        f.most("double_trouble", *m);
    }
    let owl = owl_minutes(g.at);
    if f.owl.is_none_or(|(v, _)| owl > v) {
        f.owl = Some((owl, g.at));
    }
}

fn fun_counts(c: &Ctx, from: i64) -> BTreeMap<String, Fun> {
    let mut out: BTreeMap<String, Fun> = BTreeMap::new();
    for g in c.games.iter().filter(|g| g.at >= from) {
        for p in g.players.iter().filter(|p| is_member(c, p)) {
            fun_game(out.entry(p.member.clone()).or_default(), g, p);
        }
    }
    out
}

fn fun(c: &Ctx, counts: &BTreeMap<String, Fun>) -> Value {
    let mut out = Map::new();
    for key in crate::club_screen::FUN {
        let mut rows: Vec<(&String, i64, i64)> = counts
            .iter()
            .filter(|(m, _)| c.active(m))
            .filter_map(|(m, f)| if key == "nightowl" { f.owl.map(|(v, at)| (m, v, at)) } else { Some((m, f.get(key), 0)) })
            .filter(|(_, v, _)| *v > 0)
            .collect();
        rows.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
        let leaders: Vec<Value> = rows
            .iter()
            .take(FUN_ROWS)
            .map(|(m, v, at)| {
                let mut w = c.who(m);
                w["value"] = json!(v);
                if key == "nightowl" {
                    w["at"] = json!(at);
                }
                w
            })
            .collect();
        // The leader's latest visit that made it, as a picture
        let example = rows.first().and_then(|(m, _, _)| counts[*m].examples.get(key).map(|(at, darts)| (m, at, darts))).map(|(m, at, darts)| {
            let mut w = c.who(m);
            w["at"] = json!(at);
            w["darts"] = json!(darts.iter().map(dart_json).collect::<Vec<_>>());
            w
        });
        out.insert(key.into(), json!({"leaders": leaders, "example": example}));
    }
    Value::Object(out)
}

// ---------------------------------------------------------------------------------------------
// The scenes
// ---------------------------------------------------------------------------------------------

/// One table per leaderboard stat, best first
fn leaders(c: &Ctx) -> Value {
    let rows = period_rows(c.all, c.members, period_from(&c.q.leaders, c.now), i64::MAX);
    let mut out = Map::new();
    for stat in crate::club_screen::LEADER_STATS {
        let lower = stat == "best_leg";
        let rate = RATE_STATS.contains(&stat);
        let mut r: Vec<(&String, f64, u64)> = rows
            .iter()
            .filter(|(k, _)| c.active(k))
            .map(|(k, v)| (k, v[stat].as_f64().unwrap_or(0.0), v["games"].as_u64().unwrap_or(0)))
            .filter(|(_, x, g)| *x > 0.0 && (!rate || *g as usize >= c.q.min_games))
            .collect();
        r.sort_by(|a, b| {
            let o = a.1.partial_cmp(&b.1).unwrap_or(Ordering::Equal);
            (if lower { o } else { o.reverse() }).then(b.2.cmp(&a.2))
        });
        let list: Vec<Value> = r
            .into_iter()
            .take(LEADER_ROWS)
            .map(|(k, x, g)| {
                let mut w = c.who(k);
                w["value"] = json!(x);
                w["games"] = json!(g);
                w
            })
            .collect();
        out.insert(stat.into(), json!(list));
    }
    Value::Object(out)
}

/// Averages of a member's counting games in [from, to), oldest first
fn form(c: &Ctx, member: &str, from: i64, to: i64) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for g in c.games.iter().filter(|g| g.counts() && g.at >= from && g.at < to) {
        if let Some(p) = g.players.iter().find(|p| p.member == member && p.darts > 0) {
            out.push(json!({"average": p.average, "won": p.won, "at": g.at}));
        }
    }
    out
}

fn last_n(v: Vec<Value>, n: usize) -> Vec<Value> {
    let skip = v.len().saturating_sub(n);
    v.into_iter().skip(skip).collect()
}

/// The player of the month: the best by the chosen stat among members with min_games games
fn potm(c: &Ctx) -> Value {
    let (from, to) = if c.q.potm == "last_month" { last_month(c.now) } else { (period_from("month", c.now), i64::MAX) };
    let rows = period_rows(c.all, c.members, from, to);
    let stat = c.q.potm_stat.as_str();
    let (before, after) = if stat == "rating_gain" { (coach::ratings_until(c.all, c.members, from), coach::ratings_until(c.all, c.members, to)) } else { Default::default() };
    let mut best: Option<(&String, f64, u64, &Value)> = None;
    for (k, v) in rows.iter().filter(|(k, _)| c.active(k)) {
        let games = v["games"].as_u64().unwrap_or(0);
        if (games as usize) < c.q.min_games {
            continue;
        }
        let x = match stat {
            "rating_gain" => after.get(k).map_or(0.0, |r| r.0) - before.get(k).map_or(1500.0, |r| r.0),
            s => v[s].as_f64().unwrap_or(0.0),
        };
        if x <= 0.0 {
            continue;
        }
        if best.is_none_or(|(_, bx, bg, _)| x > bx || (x == bx && games > bg)) {
            best = Some((k, x, games, v));
        }
    }
    let Some((k, x, games, v)) = best else { return Value::Null };
    let mut w = c.who(k);
    w["stat"] = json!(stat);
    w["value"] = json!(if stat == "rating_gain" { x.round() } else { x });
    w["from"] = json!(from);
    w["to"] = json!(to.min(c.now));
    w["games"] = json!(games);
    for s in ["wins", "win_pct", "average", "first9", "checkout_pct", "t180", "best_checkout", "best_leg"] {
        w[s] = v[s].clone();
    }
    w["form"] = json!(last_n(form(c, k, from, to), 12));
    w
}

/// Every member shown in a spotlight: their numbers, rating, form and where their darts land
fn spotlight(c: &Ctx, fun_sp: &BTreeMap<String, Fun>) -> Value {
    let from = period_from(&c.q.spotlight, c.now);
    let rows = period_rows(c.all, c.members, from, i64::MAX);
    let now_r = coach::ratings(c.all, c.members);
    let month_ago = coach::ratings_until(c.all, c.members, c.now - 30 * DAY);
    let mut heats: BTreeMap<String, Heat> = BTreeMap::new();
    for g in c.games.iter().filter(|g| g.at >= from) {
        for p in g.players.iter().filter(|p| is_member(c, p)) {
            let h = heats.entry(p.member.clone()).or_default();
            p.throws.iter().for_each(|d| h.add(d));
        }
    }
    let mut out: Vec<Value> = Vec::new();
    for (k, v) in rows.iter().filter(|(k, _)| c.active(k)) {
        let mut stats = v.clone();
        let f = fun_sp.get(k);
        for key in ["bnb", "busts", "bullseye", "offboard", "shanghai"] {
            stats[key] = json!(f.map_or(0, |f| f.get(key)));
        }
        let rating = now_r.get(k).filter(|(_, n)| *n >= coach::RATING_PROVISIONAL).map(|r| r.0);
        let change = rating.map(|r| (r - month_ago.get(k).map_or(1500.0, |x| x.0)).round());
        let mut w = c.who(k);
        w["games"] = v["games"].clone();
        w["stats"] = stats;
        w["rating"] = json!(rating.map(f64::round));
        w["rating_change"] = json!(change);
        w["form"] = json!(last_n(form(c, k, 0, i64::MAX), FORM_GAMES));
        w["heat"] = heats.get(k).map_or(Value::Null, Heat::json);
        out.push(w);
    }
    out.sort_by(|a, b| b["games"].as_u64().cmp(&a["games"].as_u64()).then(a["name"].as_str().cmp(&b["name"].as_str())));
    json!(out)
}

/// The club's records: the first to set a value keeps it until someone beats it
fn records(c: &Ctx) -> Value {
    let from = if c.q.records == "season" { period_from("season", c.now) } else { 0 };
    // key → (value, member, when, game)
    let mut best: BTreeMap<&'static str, (f64, String, i64, String)> = BTreeMap::new();
    let mut keep = |key: &'static str, v: f64, lower: bool, p: &GamePlayer, g: &Game| {
        if v <= 0.0 {
            return;
        }
        let better = best.get(key).is_none_or(|b| if lower { v < b.0 } else { v > b.0 });
        if better {
            best.insert(key, (v, p.member.clone(), g.at, g.id.clone()));
        }
    };
    let mut streak: BTreeMap<String, i64> = BTreeMap::new();
    let mut best_streak: Option<(i64, String, i64)> = None;
    for &g in c.games.iter().filter(|g| g.counts() && g.at >= from) {
        for p in g.players.iter().filter(|p| is_member(c, p) && p.darts > 0) {
            keep("checkout", p.best_checkout as f64, false, p, g);
            if g.base == 501 {
                keep("best_leg", p.best_leg as f64, true, p, g);
            }
            keep("t180", p.t180 as f64, false, p, g);
            if p.darts >= 9 {
                keep("average", p.average, false, p, g);
            }
            keep("first9", p.first9, false, p, g);
            let s = streak.entry(p.member.clone()).or_default();
            *s = if p.won { *s + 1 } else { 0 };
            if *s >= 2 && best_streak.as_ref().is_none_or(|b| *s > b.0) {
                best_streak = Some((*s, p.member.clone(), g.at));
            }
        }
    }
    if let Some((n, m, at)) = best_streak {
        best.insert("streak", (n as f64, m, at, String::new()));
    }
    let mut out: Vec<Value> = Vec::new();
    for key in crate::club_screen::RECORDS {
        if let Some((v, m, at, game)) = best.get(key) {
            let mut w = c.who(m);
            w["key"] = json!(key);
            w["value"] = json!(v);
            w["at"] = json!(at);
            w["game"] = json!(game);
            w["new"] = json!(c.now - at <= NEW_DAYS * DAY);
            out.push(w);
        }
    }
    json!(out)
}

/// The pairing of two active members that played each other most (or closest)
fn rivalry(c: &Ctx) -> Value {
    let from = period_from(&c.q.rivalry, c.now);
    #[derive(Default)]
    struct Pair {
        games: i64,
        wins: [i64; 2],
        legs: [i64; 2],
        last: Vec<usize>,
        at: i64,
    }
    let mut pairs: BTreeMap<(String, String), Pair> = BTreeMap::new();
    for g in c.games.iter().filter(|g| g.counts() && g.at >= from && g.players.len() == 2) {
        let (a, b) = (&g.players[0], &g.players[1]);
        if !is_member(c, a) || !is_member(c, b) || a.member == b.member || !c.active(&a.member) || !c.active(&b.member) {
            continue;
        }
        let (x, y) = if a.member < b.member { (a, b) } else { (b, a) };
        let e = pairs.entry((x.member.clone(), y.member.clone())).or_default();
        e.games += 1;
        let score = |p: &GamePlayer| if g.sets > 0 { p.sets } else { p.legs };
        e.legs[0] += score(x);
        e.legs[1] += score(y);
        if x.won {
            e.wins[0] += 1;
            e.last.push(0);
        } else if y.won {
            e.wins[1] += 1;
            e.last.push(1);
        }
        e.at = g.at;
    }
    let gap = |p: &Pair| (p.wins[0] - p.wins[1]).abs();
    let pick = pairs.iter().filter(|(_, p)| p.games >= if c.q.rivalry_mode == "closest" { 3 } else { 2 }).max_by(|a, b| {
        if c.q.rivalry_mode == "closest" {
            gap(b.1).cmp(&gap(a.1)).then(a.1.games.cmp(&b.1.games)).then(a.1.at.cmp(&b.1.at))
        } else {
            a.1.games.cmp(&b.1.games).then(gap(b.1).cmp(&gap(a.1))).then(a.1.at.cmp(&b.1.at))
        }
    });
    let Some(((x, y), p)) = pick else { return Value::Null };
    let side = |m: &str, i: usize| {
        let mut w = c.who(m);
        w["wins"] = json!(p.wins[i]);
        w["legs"] = json!(p.legs[i]);
        w
    };
    json!({"a": side(x.as_str(), 0), "b": side(y.as_str(), 1), "games": p.games, "last": last_n(p.last.iter().map(|i| json!(i)).collect(), 5), "at": p.at})
}

/// Who is on fire: rating climber, current win streak, biggest jump in average
fn fire(c: &Ctx) -> Value {
    let from = period_from(&c.q.fire, c.now);
    let before = coach::ratings_until(c.all, c.members, from);
    let now_r = coach::ratings(c.all, c.members);
    let mut played: BTreeMap<String, (f64, i64, f64, i64)> = BTreeMap::new(); // score, darts in the period; before
    let mut streak: BTreeMap<String, i64> = BTreeMap::new();
    for g in c.games.iter().filter(|g| g.counts()) {
        for p in g.players.iter().filter(|p| is_member(c, p) && p.darts > 0) {
            let e = played.entry(p.member.clone()).or_default();
            if g.at >= from {
                e.0 += p.score;
                e.1 += p.darts;
            } else {
                e.2 += p.score;
                e.3 += p.darts;
            }
            let s = streak.entry(p.member.clone()).or_default();
            *s = if p.won { *s + 1 } else { 0 };
        }
    }
    let games_in = |m: &str, since: i64, until: i64| c.games.iter().filter(|g| g.counts() && g.at >= since && g.at < until && g.players.iter().any(|p| p.member == m && p.darts > 0)).count();
    let mut rating: Option<(String, f64, f64, f64)> = None;
    let mut jump: Option<(String, f64, f64, f64)> = None;
    for (m, e) in played.iter().filter(|(m, e)| c.active(m) && e.1 > 0) {
        let r0 = before.get(m).map_or(1500.0, |r| r.0);
        let r1v = now_r.get(m).map_or(1500.0, |r| r.0);
        let gain = r1v - r0;
        if gain > 0.5 && rating.as_ref().is_none_or(|b| gain > b.1) {
            rating = Some((m.clone(), gain, r0, r1v));
        }
        if e.3 > 0 && games_in(m, from, i64::MAX) >= 2 && games_in(m, 0, from) >= c.q.min_games {
            let (now_avg, was) = (e.0 / e.1 as f64 * 3.0, e.2 / e.3 as f64 * 3.0);
            let d = now_avg - was;
            if d > 0.05 && jump.as_ref().is_none_or(|b| d > b.1) {
                jump = Some((m.clone(), d, was, now_avg));
            }
        }
    }
    let streak = streak.iter().filter(|(m, s)| c.active(m) && **s >= 2).max_by(|a, b| a.1.cmp(b.1).then(b.0.cmp(a.0)));
    let with = |m: &str, f: &dyn Fn(&mut Value)| {
        let mut w = c.who(m);
        f(&mut w);
        w
    };
    json!({
        "rating": rating.map(|(m, g, a, b)| with(m.as_str(), &|w| { w["value"] = json!(g.round()); w["before"] = json!(a.round()); w["after"] = json!(b.round()); })),
        "streak": streak.map(|(m, s)| with(m.as_str(), &|w| { w["value"] = json!(s); })),
        "jump": jump.map(|(m, d, a, b)| with(m.as_str(), &|w| { w["value"] = json!(r1(d)); w["before"] = json!(r1(a)); w["after"] = json!(r1(b)); })),
    })
}

/// Everything on every board since `from` (guests too; bots' own darts don't count)
fn count_from(c: &Ctx, from: i64) -> Value {
    let (mut games, mut darts, mut t180, mut tons, mut checkouts, mut legs) = (0i64, 0i64, 0i64, 0i64, 0i64, 0i64);
    for g in c.games.iter().filter(|g| g.at >= from && has_member(c, g)) {
        games += 1;
        if g.sets <= 1 {
            legs += g.players.iter().map(|p| p.legs).sum::<i64>();
        }
        for p in g.players.iter().filter(|p| !p.bot && is_member(c, p)) {
            darts += p.darts;
            t180 += p.t180;
            tons += p.t100 + p.t140 + p.t180;
            checkouts += p.checkouts_hit;
        }
    }
    json!({"games": games, "darts": darts, "t180": t180, "tons": tons, "checkouts": checkouts, "legs": legs})
}

fn heat(c: &Ctx) -> Value {
    let from = period_from(&c.q.heat, c.now);
    let mut h = Heat::default();
    let mut fields: BTreeMap<String, i64> = BTreeMap::new();
    for g in c.games.iter().filter(|g| g.at >= from) {
        for p in g.players.iter().filter(|p| !p.bot && is_member(c, p)) {
            for d in &p.throws {
                h.add(d);
                *fields.entry(field(d)).or_default() += 1;
            }
        }
    }
    let mut top: Vec<(String, i64)> = fields.into_iter().filter(|(f, _)| f != "Miss").collect();
    top.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    let mut out = h.json();
    out["top"] = json!(top.into_iter().take(5).map(|(f, n)| json!({"field": f, "n": n})).collect::<Vec<_>>());
    out
}

/// The latest games without a bot that a member played in, newest first (guests in them keep their name)
fn results(c: &Ctx) -> Value {
    let list: Vec<Value> = c
        .games
        .iter()
        .rev()
        .filter(|g| !g.has_bot() && g.players.len() >= 2 && has_member(c, g))
        .take(c.q.results)
        .map(|g| {
            let players: Vec<Value> = g
                .players
                .iter()
                .map(|p| json!({"name": shown_name(c, p), "member": if is_member(c, p) { p.member.clone() } else { String::new() }, "won": p.won, "score": if g.sets > 0 { p.sets } else { p.legs }, "average": p.average}))
                .collect();
            json!({"id": g.id, "at": g.at, "board": g.board, "variant": g.variant, "base": g.base, "sets": g.sets > 0, "players": players})
        })
        .collect();
    json!(list)
}

/// Milestones just reached (the last RECENT_DAYS) and the ones coming up
fn milestones(c: &Ctx) -> Value {
    #[derive(Default)]
    struct M {
        games: i64,
        t180: i64,
        darts: i64,
        ton: bool,
        done: Vec<(&'static str, i64, i64)>, // kind, value, when
    }
    let mut acc: BTreeMap<String, M> = BTreeMap::new();
    let cross = |before: i64, after: i64, targets: &[i64]| targets.iter().copied().filter(|t| before < *t && *t <= after).max();
    for g in &c.games {
        for p in g.players.iter().filter(|p| is_member(c, p) && !p.bot) {
            let e = acc.entry(p.member.clone()).or_default();
            if let Some(t) = cross(e.darts, e.darts + p.darts, &DART_TARGETS[..]) {
                e.done.push(("darts", t, g.at));
            }
            e.darts += p.darts;
            if !(g.counts() && p.darts > 0) {
                continue;
            }
            e.games += 1;
            if GAME_TARGETS.contains(&e.games) {
                e.done.push(("games", e.games, g.at));
            }
            if e.t180 == 0 && p.t180 > 0 {
                e.done.push(("first180", 1, g.at));
            }
            if let Some(t) = cross(e.t180, e.t180 + p.t180, &T180_TARGETS[..]) {
                e.done.push(("t180", t, g.at));
            }
            e.t180 += p.t180;
            if !e.ton && p.best_checkout >= 100 {
                e.ton = true;
                e.done.push(("tonplus", p.best_checkout, g.at));
            }
        }
    }
    let mut done: Vec<Value> = Vec::new();
    let mut next: Vec<(f64, Value)> = Vec::new();
    for (m, e) in acc.iter().filter(|(m, _)| c.active(m)) {
        for (kind, v, at) in e.done.iter().filter(|(_, _, at)| c.now - at <= RECENT_DAYS * DAY) {
            let mut w = c.who(m);
            w["kind"] = json!(kind);
            w["value"] = json!(v);
            w["target"] = json!(v);
            w["at"] = json!(at);
            w["done"] = json!(true);
            done.push(w);
        }
        let mut soon = |kind: &'static str, have: i64, targets: &[i64], room: i64| {
            if let Some(t) = targets.iter().copied().find(|t| *t > have) {
                if have > 0 && t - have <= room.max(t / 10) {
                    let mut w = c.who(m);
                    w["kind"] = json!(kind);
                    w["value"] = json!(have);
                    w["target"] = json!(t);
                    w["done"] = json!(false);
                    next.push((have as f64 / t as f64, w));
                }
            }
        };
        soon("games", e.games, &GAME_TARGETS[..], 2);
        soon("t180", e.t180, &T180_TARGETS[..], 1);
        soon("darts", e.darts, &DART_TARGETS[..], 0);
    }
    done.sort_by(|a, b| b["at"].as_i64().cmp(&a["at"].as_i64()));
    next.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(Ordering::Equal));
    done.extend(next.into_iter().map(|(_, w)| w));
    done.truncate(MAX_MILESTONES);
    json!(done)
}

/// Everything Club Stats shows
pub fn build(games: &[Game], members: &BTreeMap<String, String>, q: &Query, now: i64) -> Value {
    let c = Ctx::new(games, members, q, now);
    let fun_np = fun_counts(&c, period_from(&q.fun, now));
    let fun_sp = if q.spotlight == q.fun { None } else { Some(fun_counts(&c, period_from(&q.spotlight, now))) };
    let shown: Vec<&String> = c.last.keys().filter(|m| c.active(m)).collect();
    let hidden = c.last.keys().filter(|m| !c.active(m)).count();
    json!({
        "status": "ok",
        "now": now,
        "games": games.iter().filter(|g| has_member(&c, g)).count(),
        "players": shown.iter().map(|m| c.who(m)).collect::<Vec<_>>(),
        "hidden": hidden,
        "from": {
            "leaders": period_from(&q.leaders, now), "spotlight": period_from(&q.spotlight, now), "fun": period_from(&q.fun, now),
            "counters": period_from(&q.counters, now), "heat": period_from(&q.heat, now), "fire": period_from(&q.fire, now),
        },
        "leaders": leaders(&c),
        "potm": potm(&c),
        "spotlight": spotlight(&c, fun_sp.as_ref().unwrap_or(&fun_np)),
        "records": records(&c),
        "rivalry": rivalry(&c),
        "fire": fire(&c),
        "counters": {"period": count_from(&c, period_from(&q.counters, now)), "today": count_from(&c, period_from("today", now))},
        "heat": heat(&c),
        "results": results(&c),
        "milestones": milestones(&c),
        "fun": fun(&c, &fun_np),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "aaaaaaaaaaaa";
    const B: &str = "bbbbbbbbbbbb";
    const C: &str = "cccccccccccc";
    const NOW: i64 = 1_790_000_000;

    fn members() -> BTreeMap<String, String> {
        [(A, "Anna"), (B, "Ben"), (C, "Cem")].iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    fn q() -> Query {
        Query::from(|_| String::new())
    }

    fn player(member: &str, avg: f64, won: bool) -> GamePlayer {
        GamePlayer { name: member.to_uppercase(), member: member.into(), won, legs: won as i64, score: avg * 10.0, darts: 30, average: avg, first9: avg, checkouts: 3, checkouts_hit: won as i64, ..Default::default() }
    }

    fn game(id: &str, at: i64, a: GamePlayer, b: GamePlayer) -> Game {
        Game { id: id.into(), at, board: "Board 1".into(), variant: "X01".into(), base: 501, out_mode: "Double".into(), legs: 1, players: vec![a, b], ..Default::default() }
    }

    /// A dart in the middle of its bed (off the board for a miss)
    fn dart(n: i64, m: i64, r: i64, l: i64, v: i64) -> Dart {
        let (x, y) = if n == 0 || m == 0 { (0.0, 180.0) } else { super::super::coach::target_point(n, m) };
        Dart { x: Some(x / 170.0), y: Some(y / 170.0), n, m, r, l, v, ..Default::default() }
    }

    #[test]
    fn query_keeps_known_values_and_round_trips() {
        let mut p: BTreeMap<&str, &str> = BTreeMap::new();
        p.insert("inactive", "14");
        p.insert("lp", "week");
        p.insert("ps", "bogus");
        p.insert("rn", "99");
        let q = Query::from(|k| p.get(k).unwrap_or(&"").to_string());
        assert_eq!(q.inactive_days, 14);
        assert_eq!(q.leaders, "week");
        assert_eq!(q.potm_stat, "average");
        assert_eq!(q.results, 12);
        let back: BTreeMap<String, String> = q.to_query().split('&').filter_map(|kv| kv.split_once('=')).map(|(k, v)| (k.into(), v.into())).collect();
        assert_eq!(Query::from(|k| back.get(k).cloned().unwrap_or_default()), q);
    }

    #[test]
    fn inactive_members_are_hidden_until_they_play_again() {
        let m = members();
        let games = vec![
            game("1", NOW - 40 * DAY, player(A, 80.0, true), player(B, 40.0, false)),
            game("2", NOW - 39 * DAY, player(A, 80.0, true), player(B, 40.0, false)),
            game("3", NOW - DAY, player(B, 50.0, true), player(C, 45.0, false)),
        ];
        let mut query = q();
        query.leaders = "all".into();
        query.min_games = 1;
        let v = build(&games, &m, &query, NOW);
        let names: Vec<&str> = v["leaders"]["average"].as_array().unwrap().iter().map(|r| r["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["Cem", "Ben"], "Anna has not played for 39 days");
        assert_eq!(v["hidden"], 1);
        // Records stay as they were set
        assert!(v["records"].as_array().unwrap().iter().any(|r| r["key"] == "average" && r["name"] == "Anna"));
        // Nobody hidden: Anna leads
        query.inactive_days = 0;
        let v = build(&games, &m, &query, NOW);
        assert_eq!(v["leaders"]["average"][0]["name"], "Anna");
        assert_eq!(v["hidden"], 0);
    }

    #[test]
    fn fun_stats_from_the_darts() {
        let m = members();
        let mut a = player(A, 50.0, true);
        a.throws = vec![
            // 20, 1, 5: bed and breakfast
            dart(20, 1, 501, 1, 1), dart(1, 1, 481, 1, 1), dart(5, 1, 480, 1, 1),
            // S7, D7, T7: Shanghai
            dart(7, 1, 475, 1, 2), dart(7, 2, 468, 1, 2), dart(7, 3, 454, 1, 2),
            // Three treble 1s: three in a bed
            dart(1, 3, 433, 1, 3), dart(1, 3, 430, 1, 3), dart(1, 3, 427, 1, 3),
            // A miss, then out on double 1 (madhouse) after two darts at a double
            dart(0, 0, 4, 1, 4), dart(1, 2, 4, 1, 4), dart(1, 2, 2, 1, 4),
        ];
        let games = vec![game("1", NOW - DAY, a, player(B, 40.0, false))];
        let v = build(&games, &m, &q(), NOW);
        let lead = |k: &str| v["fun"][k]["leaders"][0]["value"].as_i64().unwrap_or(0);
        assert_eq!(lead("bnb"), 1);
        assert_eq!(lead("shanghai"), 1);
        // 20-1-5 is not three in a bed; T1-T1-T1 is
        assert_eq!(lead("bed"), 1);
        assert_eq!(lead("offboard"), 1);
        assert_eq!(lead("madhouse"), 1);
        assert_eq!(lead("double_trouble"), 3);
        assert_eq!(lead("marathon"), 12);
        // One single 1 and one single 5 (trebles and doubles don't count)
        assert_eq!(lead("neighbours"), 2);
        assert_eq!(v["fun"]["bnb"]["example"]["darts"].as_array().unwrap().len(), 3);
        assert_eq!(v["fun"]["bnb"]["example"]["name"], "Anna");
        assert!(v["fun"]["bagnuts"]["leaders"].as_array().unwrap().is_empty());
    }

    #[test]
    fn records_keep_the_first_to_set_them_and_mark_new_ones() {
        let m = members();
        let mut a = player(A, 60.0, true);
        a.best_checkout = 121;
        let mut b = player(B, 60.0, true);
        b.best_checkout = 121;
        let games = vec![game("1", NOW - 30 * DAY, a, player(C, 40.0, false)), game("2", NOW - DAY, b, player(C, 40.0, false))];
        let v = build(&games, &m, &q(), NOW);
        let rec = v["records"].as_array().unwrap().iter().find(|r| r["key"] == "checkout").unwrap().clone();
        assert_eq!(rec["name"], "Anna");
        assert_eq!(rec["new"], false);
    }

    #[test]
    fn rivalry_and_milestones() {
        let m = members();
        let mut games: Vec<Game> = (0..9).map(|i| game(&i.to_string(), NOW - (10 - i) * DAY, player(A, 50.0, i % 3 != 0), player(B, 50.0, i % 3 == 0))).collect();
        games.push(game("x", NOW - DAY, player(A, 50.0, true), player(C, 50.0, false)));
        let v = build(&games, &m, &q(), NOW);
        assert_eq!(v["rivalry"]["games"], 9);
        assert_eq!(v["rivalry"]["a"]["name"], "Anna");
        assert_eq!(v["rivalry"]["a"]["wins"], 6);
        assert_eq!(v["rivalry"]["b"]["wins"], 3);
        // Anna's 10th game was yesterday: done; Ben is at 9 of 10: coming up
        let ms = v["milestones"].as_array().unwrap();
        assert!(ms.iter().any(|x| x["name"] == "Anna" && x["kind"] == "games" && x["done"] == true && x["value"] == 10));
        assert!(ms.iter().any(|x| x["name"] == "Ben" && x["kind"] == "games" && x["done"] == false && x["target"] == 10));
    }

    #[test]
    fn counters_count_everything_since_the_period_start() {
        let m = members();
        let mut bot = player("", 30.0, false);
        bot.bot = true;
        let games = vec![game("1", NOW - 3600, player(A, 50.0, true), bot)];
        let v = build(&games, &m, &q(), NOW);
        assert_eq!(v["counters"]["today"]["games"], 1);
        assert_eq!(v["counters"]["today"]["darts"], 30, "a bot's darts don't count");
        // Games with a bot are not results
        assert!(v["results"].as_array().unwrap().is_empty());
    }

    #[test]
    fn only_games_with_a_member_count() {
        let mut guest_throw = player("guest", 40.0, false);
        guest_throw.throws = vec![dart(20, 3, 0, 0, 60)];
        let mut anna = player(A, 50.0, true);
        anna.throws = vec![dart(19, 1, 0, 0, 19)];
        let games = vec![
            game("1", NOW - 3600, anna, guest_throw.clone()),
            game("2", NOW - 1800, player("x", 40.0, true), guest_throw),
        ];
        let v = build(&games, &members(), &q(), NOW);
        assert_eq!(v["games"], 1);
        assert_eq!(v["counters"]["today"]["games"], 1);
        assert_eq!(v["counters"]["today"]["darts"], 30, "a guest's darts don't count");
        assert_eq!(v["heat"]["n"], 1, "only Anna's dart is on the heat map");
        let results = v["results"].as_array().unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0]["players"][1]["name"], "GUEST", "the guest in a member's game keeps the name");

        // Every player deleted: Club Stats is empty
        let v = build(&games, &BTreeMap::new(), &q(), NOW);
        assert_eq!(v["games"], 0);
        assert_eq!(v["counters"]["today"]["darts"], 0);
        assert_eq!(v["heat"]["n"], 0);
        assert!(v["results"].as_array().unwrap().is_empty());
    }
}
