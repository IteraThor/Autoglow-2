// AutoGlow Bridge - Coach in play.autodarts.com. A "Coach" item after Players opens who improved or got
// worse (each member's last weeks against the same time before) and, per member, where they stand
// against the club, what to practise, where their darts land, their doubles and their average over
// time. Read only: the numbers come from the local AutoGlow (a board PC asks its club host),
// /api/club/progress and /api/club/coach (src/club/coach.rs).
(() => {
  const HASH = '#autoglow-coach';
  /** Players with fewer games than this in either window are not compared */
  const MIN_EACH = 2;

  const { tn, srv, shortName } = window.agI18n;
  const tr = window.agI18n.t;
  const de = () => window.agI18n.lang() === 'de';
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = v => typeof v === 'number' && Number.isFinite(v);
  const fmt = (v, d = 1) => (num(v) ? v.toFixed(d) : '–');
  const when = s => (s ? new Date(s * 1000).toLocaleDateString(de() ? 'de-DE' : 'en-GB', { day: 'numeric', month: 'short' }) : '');
  const initials = n => String(n || '?').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const bridgeError = m => (/context invalidated/i.test(m || '') ? tr('AutoGlow Bridge was updated. Reload this page.') : tr('AutoGlow Bridge did not answer. Restart the browser, or reload the extension in chrome://extensions.'));
  function api(path) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage({ type: 'club', path }, (r) => {
          if (chrome.runtime.lastError) return reject(new Error(bridgeError(chrome.runtime.lastError.message)));
          if (r && r.ok) resolve(r.data); else reject(new Error(r ? srv(r.error) : tr('AutoGlow is not reachable')));
        });
      } catch {
        reject(new Error(tr('AutoGlow Bridge was updated. Reload this page.')));
      }
    });
  }

  // ---------------------------------------------------------------------------
  // The coach's tips come from the server in English. German as in the web app
  // (web/js/i18n/de-club.js); {} is a number or a part that is translated too.
  // ---------------------------------------------------------------------------
  const TIPS_DE = {
    'Aim at {} for now': 'Ziele vorerst auf {}',
    'Average until 170': 'Average bis 170',
    'Best first 9': 'Bestes First 9',
    'Best leg (darts)': 'Bestes Leg (Darts)',
    'Best match average': 'Bester Match-Average',
    'Checkout {}% against the club\'s {}%.': 'Checkout {} % gegenüber {} % im Club.',
    'Doubles drop under pressure': 'Doubles lassen unter Druck nach',
    'Doubles under pressure': 'Doubles unter Druck',
    'Finishing costs you legs': 'Das Finishing kostet dich Legs',
    'First 180': 'Erste 180',
    'First 9: {}. Average until 170 left: {}. Practise scoring in longer blocks, like 30 darts at T20, keeping the same rhythm.': 'First 9: {}. Average bis 170 Rest: {}. Übe Scoring in längeren Blöcken, etwa 30 Darts auf T20, im gleichen Rhythmus.',
    'First ton-plus checkout ({})': 'Erstes Checkout über 100 ({})',
    'Half your darts land within {} mm of the group centre (club: {} mm).': 'Die Hälfte deiner Darts landet innerhalb von {} mm um die Gruppenmitte (Club: {} mm).',
    'Highest checkout': 'Höchstes Checkout',
    'Later legs score less': 'Spätere Legs bringen weniger Punkte',
    'Leave an even number': 'Lass eine gerade Zahl stehen',
    'Left-right your darts spread {} mm, more than up-down ({} mm). That is unusual and often means the elbow moves sideways or the hand turns at release.': 'Links-rechts streuen deine Darts {} mm, mehr als oben-unten ({} mm). Das ist ungewöhnlich und heißt oft, dass sich der Ellbogen seitlich bewegt oder die Hand beim Loslassen dreht.',
    'Longest win streak': 'Längste Siegesserie',
    'Most 180s in a match': 'Meiste 180er in einem Match',
    'Odd leaves': 'Ungerade Reste',
    'On average your darts at T20 land {} mm {}. Check your stance and that the throw follows a straight line to the target.': 'Im Schnitt landen deine Darts auf T20 {} mm {}. Prüfe deinen Stand und ob der Wurf einer geraden Linie zum Ziel folgt.',
    'right, towards the 1': 'rechts, Richtung 1',
    'left, towards the 5': 'links, Richtung 5',
    'Outside': 'Außen',
    'Plan the visit into the finish': 'Plane die Aufnahme ins Finish',
    'Scoring in leg 1: {}. From leg 4 on: {}. Longer practice blocks and a steady routine between visits help keep it up.': 'Scoring in Leg 1: {}. Ab Leg 4: {}. Längere Übungsblöcke und eine feste Routine zwischen den Aufnahmen helfen, es zu halten.',
    'Strong finisher': 'Starker Finisher',
    'The Big Fish (170)': 'The Big Fish (170)',
    'Tight grouping': 'Enge Gruppierung',
    'Up-down your darts spread {} mm, left-right only {} mm{}. Keep the elbow up and release at the same point every time.': 'Oben-unten streuen deine Darts {} mm, links-rechts nur {} mm{}. Halte den Ellbogen oben und lass jedes Mal am selben Punkt los.',
    ': usually release timing': ': meist das Timing beim Loslassen',
    ' and your T20 group sits {} mm low: that usually means the elbow drops or the dart is let go late': ' und deine T20-Gruppe liegt {} mm zu tief: Das heißt meist, dass der Ellbogen absinkt oder der Dart zu spät losgelassen wird',
    'When your opponent is close to a finish you hit {}% at the double, otherwise {}%. Practise doubles with a target to beat so every dart matters.': 'Wenn dein Gegner kurz vor dem Finish steht, triffst du {} % auf das Double, sonst {} %. Übe Doubles mit einem Ziel, das du schlagen willst, damit jeder Dart zählt.',
    'With your spread, aiming at {} scores {} points per dart, {} more than T20 ({}). Its neighbours are kinder to misses. Switch back once your group tightens.': 'Bei deiner Streuung bringt das Zielen auf {} {} Punkte pro Dart, {} mehr als T20 ({}). Seine Nachbarn verzeihen Fehlwürfe eher. Wechsle zurück, sobald deine Gruppierung enger wird.',
    'You hit {} with {} of {} darts ({}%), against {}% on all doubles.{} Bob\'s 27 or doubles around the clock train every double.': 'Du triffst {} mit {} von {} Darts ({} %), gegenüber {} % auf alle Doubles.{} Bob’s 27 oder Doubles rund um die Uhr trainieren jedes Double.',
    'Most misses go {}.': 'Die meisten Fehlwürfe gehen {}.',
    'inside, into the single': 'nach innen, ins Single',
    'outside the board': 'außerhalb des Boards',
    'into the {}': 'in die {}',
    '{} needs work': '{} braucht Arbeit',
    '{} is your double': '{} ist dein Double',
    '{}% on your most needed double ({}/{}).': '{} % auf dein meistgebrauchtes Double ({}/{}).',
    'Your checkout is {}%, the club\'s is {}%.{} Spend at least half your practice on doubles.': 'Dein Checkout liegt bei {} %, das des Clubs bei {} %.{} Verbringe mindestens die Hälfte deines Trainings mit Doubles.',
    'Your most needed double is {} ({}/{}).': 'Dein meistgebrauchtes Double ist {} ({}/{}).',
    'Your misses are high and low': 'Deine Fehlwürfe gehen nach oben und unten',
    'Your misses go left and right': 'Deine Fehlwürfe gehen nach links und rechts',
    'Your scoring fades after the first 9': 'Dein Scoring lässt nach den First 9 nach',
    'Your T20 group sits to one side': 'Deine T20-Gruppe liegt seitlich',
    '{}% of the times you came under 170 you left a score no three darts can finish (159, 162, 163, 165, 166, 168, 169). Near 200, think one visit ahead.': 'In {} % der Fälle unter 170 hast du einen Rest gelassen, den keine drei Darts checken können (159, 162, 163, 165, 166, 168, 169). Denk um die 200 eine Aufnahme voraus.',
    '{}% of your visits into the last 40 left an odd score, which costs a dart to set up. Aim to leave 32, 40 or 16: a miss there still leaves a double.': '{} % deiner Aufnahmen in die letzten 40 ließen einen ungeraden Rest, der einen Dart zum Stellen kostet. Versuche 32, 40 oder 16 stehen zu lassen: Ein Fehlwurf dort lässt immer noch ein Double.',
    'Too many stray darts': 'Zu viele Streudarts',
    '{}% of your scoring darts score under 10 points, the club\'s {}%. Fewer of those raises your average faster than more trebles: keep the group tight around the treble.': '{} % deiner Scoring-Darts bringen unter 10 Punkte, im Club {} %. Weniger davon hebt deinen Average schneller als mehr Triples: Halte die Gruppe eng um das Triple.',
    'Stray darts': 'Streudarts',
    'Getting to a double takes long': 'Der Weg zum Double dauert lange',
    'In a 501 leg you need {} darts to reach a double, the club {}. Legs are won in the scoring: every visit under 60 adds a visit to the leg.': 'In einem 501-Leg brauchst du {} Darts bis zum ersten Dart auf ein Double, der Club {}. Legs werden im Scoring gewonnen: Jede Aufnahme unter 60 macht das Leg eine Aufnahme länger.',
    'Darts to a double': 'Darts bis zum Double',
    'Closing out the leg takes long': 'Das Leg zuzumachen dauert lange',
    'From your first dart at a double you need {} darts to win the leg, the club {}. That counts the darts at the double and the ones to set it up again after a miss.': 'Ab deinem ersten Dart auf ein Double brauchst du {} Darts, um das Leg zu gewinnen, der Club {}. Das zählt die Darts aufs Double und die, mit denen du es nach einem Fehlwurf neu stellst.',
    'Darts to close a leg': 'Darts zum Leg-Gewinn',
    'Slow starts with the throw': 'Langsamer Start mit Anwurf',
    'Your first 9 with the throw is {}, against it {}. The leg you start is the easiest one to win: begin it with the same routine as any other visit.': 'Dein First 9 mit Anwurf liegt bei {}, ohne Anwurf bei {}. Das Leg mit Anwurf ist am leichtesten zu gewinnen: Beginne es mit derselben Routine wie jede andere Aufnahme.',
    'First 9 with the throw': 'First 9 mit Anwurf',
    'Finishes from {} let legs go': 'Finishes von {} kosten Legs',
    'Starting a visit on {} to {} you finish {}% of the time, the club {}%. {}': 'Beginnst du eine Aufnahme auf {} bis {}, checkst du in {} % der Fälle, der Club in {} %. {}',
    'That is all about the doubles: Bob\'s 27 trains every one.': 'Hier geht es nur um die Doubles: Bob’s 27 trainiert jedes davon.',
    'These take a single to leave your double, then the double: know your two-dart routes.': 'Dafür braucht es ein Single, das dein Double stehen lässt, und dann das Double: Kenne deine Wege mit zwei Darts.',
    'These start with a treble: T20, T19 and T18 have to work as finishing darts too, not only for scoring.': 'Die beginnen mit einem Triple: T20, T19 und T18 müssen auch als Finish-Darts sitzen, nicht nur beim Scoring.',
    'Set up {} when you can': 'Stell dir wenn möglich {}',
    '{} is your best double ({}%, {}/{}), {} only {}%. When you have the choice, leave {} rather than {}.': '{} ist dein bestes Double ({} %, {}/{}), {} nur {} %. Wenn du die Wahl hast, lass lieber {} stehen als {}.',
    'Holds the throw': 'Hält den Anwurf',
    'You win {}% of the legs you start, the club {}%.': 'Du gewinnst {} % der Legs mit Anwurf, der Club {} %.',
    'Legs won with the throw': 'Legs mit Anwurf gewonnen',
  };
  const TIP_RES = Object.entries(TIPS_DE).filter(([k]) => k.includes('{}'))
    .map(([k, v]) => [new RegExp(`^${k.split('{}').map(escRe).join('(.+?)')}$`, 's'), v]);
  function coachText(s) {
    s = String(s == null ? '' : s);
    if (!de() || !s.trim()) return s;
    if (TIPS_DE[s]) return TIPS_DE[s];
    const lead = s.match(/^\s+/);
    if (lead) return lead[0] + coachText(s.slice(lead[0].length));
    for (const [re, v] of TIP_RES) {
      const m = re.exec(s);
      if (m) { let i = 0; return v.replace(/\{\}/g, () => coachText(m[++i])); }
    }
    return srv(s);
  }

  // Practice the tips point to (same as the web app's coach)
  const DRILLS = {
    grouping: ['20s grouping', '30 darts at the 20. Judge only how close together they land, not the score.'],
    ladder: ['40 → 20 → 10', 'Play out 40 like a match: a single 20 leaves D10, a single 10 leaves D5. Count the darts per finish.'],
    bobs27: ['Bob’s 27', 'Start on 27. Three darts at each double from D1 to D20, then bull: a hit adds its value, three misses take the double off.'],
    doubles: ['Doubles around the clock', 'D1 to D20 and bull in order: move on with each hit. Count the darts.'],
    scoring20: ['T20 scoring, 30 darts', 'Ten visits at T20 with the same rhythm. Beat your total next time.'],
    scoring19: ['T19 scoring, 30 darts', 'Ten visits at T19. With a wide group it scores more than T20.'],
  };

  const ICON = {
    nav: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17l6-6 4 4 8-8"/><path d="M14 7h7v7"/></svg>',
    target: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/></svg>',
    star: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/></svg>',
  };

  const CSS = (window.__autoglowCSS || '') + `
  .av{width:34px;height:34px;border-radius:50%;display:grid;place-items:center;background:#0b55df33 center/cover no-repeat;color:#fff;font-weight:800;font-size:13px;flex:none}
  .av.md{width:56px;height:56px;font-size:20px}
  .av.xl{width:108px;height:108px;font-size:40px;box-shadow:0 0 0 4px #ffffff14}
  .num{font-family:"Bebas Neue",sans-serif;font-weight:400;font-variant-numeric:tabular-nums}
  .up{color:var(--green)}.down{color:var(--red)}.same,.na{color:var(--muted)}
  /* Every player as a card to pick, the most improved first */
  .strip{display:flex;gap:10px;overflow-x:auto;padding:4px 2px 14px;margin-bottom:10px;scroll-snap-type:x proximity;scrollbar-width:thin;scrollbar-color:#ffffff30 transparent}
  .pick{all:unset;box-sizing:border-box;position:relative;flex:none;width:108px;display:flex;flex-direction:column;align-items:center;gap:7px;padding:14px 6px 10px;border-radius:16px;background:var(--card);border:2px solid transparent;cursor:pointer;scroll-snap-align:start;transition:border-color .15s,background .15s}
  .pick:hover{background:#ffffff14}.pick.on{border-color:#2dd4bf;background:#2dd4bf1a}.pick:focus-visible{outline:2px solid var(--blue2)}
  .pick b{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px}
  .pick i{font:400 20px/1 "Bebas Neue",sans-serif;font-style:normal}
  .pick.dim .av{opacity:.5}.pick.dim b{color:var(--muted)}
  .pick .crown{position:absolute;top:7px;right:9px;color:var(--yellow);display:flex}.pick .crown svg{width:16px;height:16px}
  /* The spotlight: who, how much, the line, and the four numbers */
  .hero{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.35fr);grid-template-areas:"who chart" "jump chart" "tiles tiles";gap:18px 36px;padding:28px;margin-bottom:36px;
    background:radial-gradient(110% 150% at 0% 0%,#2dd4bf2e,transparent 55%),var(--card)}
  .hero.t-down{background:radial-gradient(110% 150% at 0% 0%,#e24e672e,transparent 55%),var(--card)}
  .hero.t-na,.hero.t-same{background:var(--card)}
  .hero .who{grid-area:who;display:flex;align-items:center;gap:20px;min-width:0}
  .hero h2{font-size:46px;line-height:1;margin:8px 0 4px;overflow-wrap:anywhere}
  .badge{display:inline-flex;align-items:center;gap:6px;padding:5px 12px;border-radius:99px;background:#f7d45826;color:var(--yellow);font:800 11px/1 var(--sans);letter-spacing:.06em;text-transform:uppercase}
  .badge svg{width:14px;height:14px}.badge.plain{background:var(--chipbg);color:var(--tab)}
  .hero .jump{grid-area:jump;align-self:start}
  .hero .big{font-size:96px;line-height:.85}
  .hero .bigl{color:#cacfd9;font-size:15px;margin-top:8px}.hero .bigl b{color:#fff}
  .hero .chart{grid-area:chart;align-self:center;min-width:0}
  .hero .htiles{grid-area:tiles;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
  .ht{background:#00000040;border-radius:12px;padding:12px 14px;min-width:0}
  .ht small{display:block;color:var(--muted);font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase}
  .ht b{font:400 32px/1.1 "Bebas Neue",sans-serif}.ht span{display:block;color:var(--muted);font-size:12px}.ht span i{font-style:normal;font-weight:800}
  @media (max-width:820px){.hero{grid-template-columns:minmax(0,1fr);grid-template-areas:"who" "jump" "chart" "tiles";padding:20px}
    .hero .htiles{grid-template-columns:repeat(2,minmax(0,1fr))}.hero .big{font-size:68px}.av.xl{width:80px;height:80px;font-size:30px}.hero h2{font-size:34px}}
  .hc{width:100%;height:auto;display:block}
  .hc .win{fill:#2dd4bf12}.hc .win.down{fill:#e24e6712}.hc .cut{stroke:#ffffff40;stroke-dasharray:3 4}
  .hc .gl{fill:none;stroke-width:2.5;stroke-linejoin:round}.hc .gl.was{stroke:#707580}.hc .gl.now{stroke:#5eead4}.hc .gl.now.down{stroke:#ff8296}
  .hc .mean{stroke-width:2;stroke-dasharray:6 5}.hc .mean.was{stroke:#9aa0a6}.hc .mean.now{stroke:#5eead4}.hc .mean.now.down{stroke:#ff8296}
  .hc circle{stroke:var(--card);stroke-width:2}.hc .d.was{fill:#707580}.hc .d.now{fill:#5eead4}.hc .d.now.down{fill:#ff8296}
  .hc text{fill:var(--muted);font:600 13px var(--sans)}.hc .ml{font-weight:800;fill:#cacfd9}.hc .ml.now{fill:#5eead4}.hc .ml.now.down{fill:#ff8296}
  /* The picked player's game in detail */
  .ph2{display:flex;align-items:flex-end;gap:14px;margin:0 0 16px;flex-wrap:wrap}.ph2 h2{font-size:32px;margin:0}.ph2 .r{margin-left:auto}
  .cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:24px;margin-bottom:24px;align-items:start}
  /* Where you stand: each number against the club's; a bar left (red) = weaker, right (green) = stronger */
  .sk{display:grid;grid-template-columns:minmax(84px,120px) 62px minmax(60px,1fr) 70px;align-items:center;gap:12px;padding:8px 0;border-top:1px solid var(--line)}
  .sk.hd{border-top:0;padding:0 0 4px;color:var(--muted);font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase}
  .sk.hd .ax{display:flex;justify-content:space-between}.sk.hd span:nth-child(2),.sk.hd span:last-child{text-align:right}
  .sk .l{font-weight:700}.sk .v{font-size:26px;line-height:1;text-align:right}
  .sk .bar{position:relative;height:10px;border-radius:99px;background:#ffffff10}
  .sk .bar::after{content:"";position:absolute;left:calc(50% - 1px);top:-5px;bottom:-5px;width:2px;border-radius:2px;background:#ffffff70}
  .sk .bar i{position:absolute;top:0;bottom:0}.sk .bar i.up{left:50%;background:var(--green);border-radius:0 99px 99px 0}
  .sk .bar i.down{right:50%;background:var(--red);border-radius:99px 0 0 99px}
  .sk .c{color:var(--muted);font-size:12px;text-align:right;white-space:nowrap}.sk.na .v{color:#707580}
  @media (max-width:560px){.sk{grid-template-columns:minmax(0,1fr) auto auto;row-gap:6px}.sk .bar{grid-column:1/-1;grid-row:2}.sk.hd{display:none}}
  /* What to practise */
  .tipc{display:flex;gap:12px;padding:14px;border-radius:14px;background:var(--chipbg);margin-top:10px}.tipc:first-of-type{margin-top:0}
  .tipc .ic{width:34px;height:34px;border-radius:10px;display:grid;place-items:center;flex:none;color:var(--yellow);background:#f7d45822}
  .tipc.good .ic{color:var(--green);background:#12cf8122}
  .tipc b{display:block;font-size:15px}.tipc p{margin:4px 0 0;color:#cacfd9}
  .drill{margin-top:10px;padding:9px 12px;border-radius:10px;background:#2dd4bf14;color:#e3e5ea}.drill b{display:inline;font-size:inherit;color:#5eead4}
  /* Boards */
  .board{position:relative;width:100%;max-width:360px;aspect-ratio:1;margin:0 auto}
  .board svg,.board canvas{position:absolute;inset:0;width:100%;height:100%}.board canvas,.board .top{pointer-events:none}
  .board path,.board circle{stroke:rgba(255,255,255,.09);stroke-width:.6}
  .b-s0{fill:#1b1c21}.b-s1{fill:#2a2c33}.b-r0{fill:#3a2a2f}.b-r1{fill:#25352f}.b-num{fill:var(--muted);font:600 13px var(--sans)}
  .board .ell{fill:none;stroke:#fff;stroke-width:1.4;stroke-dasharray:4 3}.board .best{fill:none;stroke:#5eead4;stroke-width:2.5}.board .dot{fill:#fff;stroke:none}
  .legend{display:flex;align-items:center;justify-content:center;gap:8px;color:var(--muted);font-size:12px;margin-top:10px}
  .legend i{width:110px;height:8px;border-radius:99px;background:linear-gradient(90deg,#14b8a6,#facc15 55%,#f43f5e)}
  .legend i.good{background:linear-gradient(90deg,#f43f5e,#facc15,#14b8a6)}
  .say{margin:12px 0 0;color:#cacfd9;text-align:center}.say b{color:#5eead4}
  .dbl{display:grid;grid-template-columns:44px minmax(0,1fr) 96px;gap:10px;align-items:center;padding:3px 0}
  .dbl .t{height:8px;border-radius:99px;background:#ffffff10;overflow:hidden}.dbl .t i{display:block;height:100%;border-radius:99px}
  .dbl span{color:var(--muted);font-size:12px;text-align:right;font-variant-numeric:tabular-nums}.dbls{margin-top:14px}
  /* Over time */
  .trend svg{width:100%;height:auto;display:block}.trend .ln{fill:none;stroke:#5eead4;stroke-width:2.5;stroke-linejoin:round}
  .trend .pt{fill:var(--card);stroke:#5eead4;stroke-width:2}.trend .gl{stroke:var(--line)}.trend text{fill:var(--muted);font-size:11px;font-family:var(--sans)}
  .tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:10px;margin-top:14px}
  .tile{background:var(--chipbg);border-radius:12px;padding:12px}.tile small{display:block;color:var(--muted);font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase}
  .tile b{font-family:"Bebas Neue",sans-serif;font-weight:400;font-size:32px;line-height:1.1}.tile span{display:block;color:var(--muted);font-size:12px}
  /* How your legs go: a leg in two halves, and finishes by range against the club */
  .legs{margin-bottom:24px}.legs-in{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,380px),1fr));gap:24px 36px;align-items:start}
  .lb{display:grid;grid-template-columns:48px minmax(0,1fr) 40px;gap:10px;align-items:center;padding:5px 0}.lb .l{font-weight:700}.lb .v{font-size:26px;line-height:1;text-align:right}
  .lb .t{display:flex;height:26px;border-radius:8px;overflow:hidden;background:#ffffff08}
  .lb .t i{display:flex;align-items:center;justify-content:center;min-width:22px;font:800 12px/1 var(--sans);font-style:normal;color:#0b0c0f}
  .lb .t i.a,.lg b.a{background:#5eead4}.lb .t i.b,.lg b.b{background:#facc15}
  .lg{justify-content:flex-start;flex-wrap:wrap}.lg b{display:inline-block;width:10px;height:10px;border-radius:3px;margin-left:6px}.lg b:first-child{margin-left:0}
  .lg b.you{background:#2dd4bf}.lg em{display:inline-block;width:2px;height:12px;background:#fff;margin-left:8px}
  .rg{display:grid;grid-template-columns:62px minmax(0,1fr) 96px;gap:10px;align-items:center;padding:5px 0}
  .rg .t{position:relative;height:10px;border-radius:99px;background:#ffffff10}.rg .t i{position:absolute;left:0;top:0;bottom:0;border-radius:99px;background:#2dd4bf}
  .rg .t em{position:absolute;top:-4px;bottom:-4px;width:2px;margin-left:-1px;border-radius:2px;background:#fff}
  .rg span{color:var(--muted);font-size:12px;text-align:right;font-variant-numeric:tabular-nums}
  `;

  // ---------------------------------------------------------------------------
  // Sidebar item, right under Players (same look as Players and Local Tournament)
  // ---------------------------------------------------------------------------
  const navHost = document.createElement('div');
  navHost.setAttribute('data-autoglow', 'coach-nav');
  const navRoot = navHost.attachShadow({ mode: 'open' });
  navRoot.innerHTML = `<style>
    :host{display:block}:host(.top){display:flex}
    a{display:flex;align-items:center;gap:10px;text-decoration:none;cursor:pointer;color:inherit;font:inherit;border-radius:8px;white-space:nowrap}
    a:hover{background:#ffffff0d}a.on{background:#ffffff14;color:#fff}
    :host(.top) a{position:relative;border-radius:0;background:none;gap:7px}:host(.top) a:hover,:host(.top) a.on{color:#fff!important}
    :host(.top) a.on::after{content:"";position:absolute;left:0;right:0;bottom:0;height:2px;background:#fff}
    :host(.bottom) a{flex-direction:column;gap:4px;justify-content:center}:host(.bottom) svg{width:20px;height:20px}
    svg{width:18px;height:18px;flex:none}
    :host(.top) svg{display:none}:host(.bottom) svg{display:block}
    a{color:#2dd4bf!important}:host(.top) a:hover,:host(.top) a.on,a:hover,a.on{color:#5eead4!important}
    :host(.top) a.on::after{background:#2dd4bf!important}
  </style><a id="item">${ICON.nav}<span></span></a>`;
  const navItem = navRoot.getElementById('item');
  function labelNav() {
    navItem.title = tr('Coach');
    navItem.querySelector('span').textContent = tr('Coach');
  }
  labelNav();
  navItem.addEventListener('click', (e) => { e.preventDefault(); go(); });

  function placeNav() {
    const p = document.querySelector('[data-autoglow="players-nav"]');
    if (!p || !p.parentElement) {
      if (navHost.isConnected) navHost.remove();
      return;
    }
    if (p.nextElementSibling !== navHost) p.after(navHost);
    navHost.className = p.className;
    const sample = p.shadowRoot && p.shadowRoot.getElementById('item');
    if (sample) navItem.style.cssText = sample.style.cssText;
  }

  // ---------------------------------------------------------------------------
  // Page. #autoglow-coach = who improved, #autoglow-coach/<member id> = that member
  // ---------------------------------------------------------------------------
  const pageHost = document.createElement('div');
  pageHost.setAttribute('data-autoglow', 'coach-page');
  const root = pageHost.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${CSS}</style><div class="pg" id="pg"></div>`;
  const pg = root.getElementById('pg');

  const view = { days: null, period: 'season' }; // days: picked on the first visit (see loadProgress)
  let members = null; // the roster, for names and pictures
  let progress = null; // { days, data } or { days, error }
  const coaches = new Map(); // "id|period" → that member's coach numbers, while the page is open
  let current = null; // the player in the spotlight
  let seq = 0;
  let shown = null; // the hash on screen

  const isOpen = () => location.hash === HASH || location.hash.startsWith(`${HASH}/`);
  const memberId = () => decodeURIComponent(location.hash.slice(HASH.length + 1));
  function go() {
    if (location.hash !== HASH) history.pushState(null, '', location.pathname + location.search + HASH);
    sync();
  }
  /** Another player in the spotlight; the address follows (no history step per click) */
  function pick(id) {
    history.replaceState(null, '', `${location.pathname}${location.search}${HASH}/${encodeURIComponent(id)}`);
    shown = location.hash;
    render(false);
  }
  const placePage = () => window.__autoglowMount.mountPage(pageHost, pg);

  function dimNative() {
    const box = navHost.parentElement;
    if (!box) return;
    const open = isOpen();
    for (const a of box.querySelectorAll('a[aria-current]')) a.style.color = open ? 'var(--color-black-20, #cacfd9)' : '';
    for (const d of box.querySelectorAll(':scope > div[aria-hidden="true"]')) d.style.opacity = open ? '0' : '';
  }

  function sync() {
    const open = isOpen();
    navItem.classList.toggle('on', open);
    dimNative();
    if (!open) {
      shown = null;
      if (pageHost.isConnected) window.__autoglowMount.unmountPage(pageHost);
      return;
    }
    placePage();
    if (shown !== location.hash) { shown = location.hash; members = null; progress = null; coaches.clear(); render(true); }
  }

  const subtabs = (items, cur, act) => `<div class="subtabs">${items.map(([k, n]) => `<button data-act="${act}" data-v="${k}" class="${String(k) === String(cur) ? 'on' : ''}">${n}</button>`).join('')}</div>`;
  const shortOf = p => p.short || shortName(p.name);

  // --- Pictures: members' photos (tournament.js asks the extension for them) ---------------------
  const pics = window.__autoglowPics;
  const avColor = n => `hsl(${[...String(n || '').toLowerCase()].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)} 55% 38%)`;
  const avatar = (p, size = '') => `<span class="av ${size}"${pics.attrs(p, `background-color:${avColor(p.name)};`)}>${esc(initials(p.name))}</span>`;

  // --- Who improved: each member's last weeks against the same time before -------------------
  const WINDOWS = [[28, '4 weeks', 'in the last 4 weeks', 'Last 4 weeks'], [91, '3 months', 'in the last 3 months', 'Last 3 months'], [365, '12 months', 'in the last 12 months', 'Last 12 months']];
  const win = () => WINDOWS.find(w => w[0] === view.days) || WINDOWS[0];
  /** A change in average smaller than this counts as about the same */
  const LEAST = 1;

  function valueOf(r, key, side) {
    if (key === 'rating') return r.rating[side] == null ? 1500 : r.rating[side];
    return r[side][key];
  }
  /** The change in average as the two shown numbers give it, or null when there is too little to compare */
  function avgChange(r) {
    if (!r || r.now.games < MIN_EACH || r.before.games < MIN_EACH || !num(r.now.average) || !num(r.before.average)) return null;
    return Number(r.now.average.toFixed(1)) - Number(r.before.average.toFixed(1));
  }

  async function loadProgress() {
    if (progress && progress.days === view.days) return;
    // First visit: the shortest time in which somebody can be compared, so the spotlight has a story
    const tries = view.days ? [view.days] : WINDOWS.map(w => w[0]);
    for (const d of tries) {
      try {
        progress = { days: d, data: await api(`progress?days=${d}`) };
      } catch (e) {
        progress = { days: d, error: e.message };
        break;
      }
      if (progress.data.rows.some(r => avgChange(r) !== null)) break;
    }
    view.days = progress.days;
  }

  /** Every member: the most improved first, then who played but can't be compared yet, then the rest */
  function ranked() {
    const rows = (progress && progress.data && progress.data.rows) || [];
    const byId = Object.fromEntries(rows.map(r => [r.member, r]));
    const list = members.map(p => { const r = byId[p.id] || null; return { p, r, c: avgChange(r) }; });
    const tier = x => (x.c !== null ? 0 : x.r && x.r.now.games ? 1 : x.r ? 2 : 3);
    return list.sort((a, b) => tier(a) - tier(b) || (tier(a) === 0 ? b.c - a.c : 0)
      || ((b.r ? b.r.now.games : 0) - (a.r ? a.r.now.games : 0)) || shortOf(a.p).localeCompare(shortOf(b.p)));
  }
  const dirOf = x => (x.c === null ? 'na' : x.c >= LEAST ? 'up' : x.c <= -LEAST ? 'down' : 'same');
  const arrow = c => (c > 0 ? '▲' : c < 0 ? '▼' : '');

  const head = () => `<div class="ph"><div><h1>${tr('Coach')}</h1></div>
    <div class="r">${subtabs(WINDOWS.map(w => [w[0], tr(w[1])]), view.days, 'days')}</div></div>`;

  function strip(list, sel) {
    const chip = (x, i) => {
      const dir = dirOf(x);
      const crown = i === 0 && dir === 'up' ? `<span class="crown" title="${tr('Most improved')}">${ICON.star}</span>` : '';
      const val = x.c === null ? '–' : `${arrow(x.c)} ${Math.abs(x.c).toFixed(1)}`;
      return `<button class="pick${x === sel ? ' on' : ''}${x.c === null ? ' dim' : ''}" data-act="pick" data-v="${esc(x.p.id)}"${x.c === null ? ` title="${tr('Not enough games to compare')}"` : ''}>${crown}${avatar(x.p, 'md')}<b>${esc(shortOf(x.p))}</b><i class="${dir}">${val}</i></button>`;
    };
    return `<div class="strip">${list.map(chip).join('')}</div>`;
  }

  /** Each game's average, the time before against the window, and both times' averages as flat lines */
  function heroChart(r, dir) {
    const f = (r && r.form) || [];
    if (f.length < 2) return ''; // the jump above already says there is too little
    const W = 560, H = 200, L = 8, Rr = 8, T = 28, B = 30;
    const vals = f.map(e => e[1]).concat([r.before.average, r.now.average].filter(num));
    const pad = Math.max(3, (Math.max(...vals) - Math.min(...vals)) * 0.12);
    const lo = Math.min(...vals) - pad, hi = Math.max(...vals) + pad;
    const n = f.length, x = i => L + (i / (n - 1)) * (W - L - Rr), y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
    const cut = f.findIndex(e => e[2]); // the first game in the window
    const xs = cut > 0 ? (x(cut - 1) + x(cut)) / 2 : cut === 0 ? L : W - Rr;
    const tone = dir === 'down' ? ' down' : '';
    const line = (a, b, cls) => (b > a ? `<polyline class="gl ${cls}" points="${f.slice(a, b + 1).map((e, k) => `${x(a + k).toFixed(1)},${y(e[1]).toFixed(1)}`).join(' ')}"/>` : '');
    let s = '';
    if (cut >= 0) s += `<rect x="${xs.toFixed(1)}" y="4" width="${(W - xs).toFixed(1)}" height="${H - B - 2}" rx="8" class="win${tone}"/>`;
    if (cut > 0) s += `<line x1="${xs.toFixed(1)}" x2="${xs.toFixed(1)}" y1="4" y2="${H - B + 2}" class="cut"/>`;
    if (cut !== 0 && num(r.before.average)) {
      const yy = y(r.before.average).toFixed(1);
      s += `<line x1="${L}" x2="${xs.toFixed(1)}" y1="${yy}" y2="${yy}" class="mean was"/><text x="${L + 2}" y="${yy - 7}" class="ml">${fmt(r.before.average)}</text>`;
    }
    if (cut >= 0 && num(r.now.average)) {
      const yy = y(r.now.average).toFixed(1);
      s += `<line x1="${xs.toFixed(1)}" x2="${W - Rr}" y1="${yy}" y2="${yy}" class="mean now${tone}"/><text x="${W - Rr - 2}" y="${yy - 7}" text-anchor="end" class="ml now${tone}">${fmt(r.now.average)}</text>`;
    }
    if (cut === -1) s += line(0, n - 1, 'was');
    else { s += line(0, cut - 1, 'was'); s += line(Math.max(0, cut - 1), n - 1, `now${tone}`); }
    s += f.map((e, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(e[1]).toFixed(1)}" r="4.5" class="d ${e[2] ? `now${tone}` : 'was'}"><title>${fmt(e[1])} · ${esc(when(e[0]))}</title></circle>`).join('');
    if (cut > 0) s += `<text x="${((L + xs) / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle">${tr('Before')}</text>`;
    if (cut >= 0) s += `<text x="${((xs + W - Rr) / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle">${tr(win()[3])}</text>`;
    return `<svg class="hc" viewBox="0 0 ${W} ${H}" role="img" aria-label="${tr('Average')}">${s}</svg>`;
  }

  function hero(sel, list) {
    const { p, r } = sel;
    const dir = dirOf(sel);
    const compared = list.filter(x => x.c !== null);
    const place = compared.indexOf(sel) + 1;
    const span = tr(win()[2]);
    const badge = place === 1 && dir === 'up' ? `<span class="badge">${ICON.star}${tr('Most improved')}</span>`
      : place ? `<span class="badge plain">${tr('#{n} of {total}', { n: place, total: compared.length })}</span>` : '';
    const games = r ? tr('{now} games {span}, {before} before', { now: r.now.games, before: r.before.games, span }) : tr('No games {span}.', { span });
    const jump = sel.c !== null
      ? `<div class="num big ${dir}">${arrow(sel.c)} ${Math.abs(sel.c).toFixed(1)}</div><div class="bigl">${tr('Average')} ${fmt(r.before.average)} → <b>${fmt(r.now.average)}</b></div>`
      : `<div class="bigl">${r && r.now.games ? tr('Too few games to compare yet: players need {n} games in both times.', { n: MIN_EACH }) : tr('Play a few games and the change shows here.')}</div>`;
    const tile = ([k, label, d, unit]) => {
      const a = valueOf(r, k, 'before'), b = valueOf(r, k, 'now');
      const both = k === 'rating' ? r.now.games > 0 : r.before.games > 0 && r.now.games > 0;
      const diff = both && num(a) && num(b) ? Number(b.toFixed(d)) - Number(a.toFixed(d)) : null;
      const dl = diff === null ? '' : Math.abs(diff) < 10 ** -d / 2 ? '<i class="same">±0</i> ' : `<i class="${diff > 0 ? 'up' : 'down'}">${arrow(diff)} ${Math.abs(diff).toFixed(d)}</i> `;
      return `<div class="ht"><small>${tr(label)}</small><b>${num(b) && (k === 'rating' || r.now.games) ? `${b.toFixed(d)}${unit}` : '–'}</b><span>${dl}${num(a) && (k === 'rating' || r.before.games) ? tr('before {v}', { v: `${a.toFixed(d)}${unit}` }) : tr('nothing before')}</span></div>`;
    };
    const tiles = r ? `<div class="htiles">${[['average', 'Average', 1, ''], ['first9', 'First 9', 1, ''], ['checkout_pct', 'Checkout', 1, '%'], ['rating', 'Club rating', 0, '']].map(tile).join('')}</div>` : '';
    return `<div class="card hero t-${dir}">
      <div class="who">${avatar(p, 'xl')}<div>${badge}<h2>${esc(shortOf(p))}</h2>${p.nickname ? `<div class="muted">“${esc(p.nickname)}”</div>` : ''}<div class="muted small">${games}</div></div></div>
      <div class="jump">${jump}</div>
      <div class="chart">${r ? heroChart(r, dir) : ''}</div>
      ${tiles}</div>`;
  }

  async function render(fresh) {
    const mine = ++seq;
    if (fresh) { pg.innerHTML = `<div class="card muted">${tr('Loading…')}</div>`; window.scrollTo(0, 0); }
    try {
      if (!members) members = (await api('members')).players || [];
      await loadProgress();
    } catch (e) {
      if (mine === seq) pg.innerHTML = `${head()}<div class="err">${esc(e.message)}</div>`;
      return;
    }
    if (mine !== seq) return;
    if (!members.length) { pg.innerHTML = `${head()}<div class="card">${tr('No members yet. Add them in AutoGlow under <b>Players</b>.')}</div>`; return; }
    const list = ranked();
    const sel = list.find(x => x.p.id === memberId()) || list[0];
    current = sel;
    const old = root.querySelector('.strip'), left = old ? old.scrollLeft : 0;
    const oldDetail = root.getElementById('detail'), tall = oldDetail ? oldDetail.offsetHeight : 0;
    const note = progress.error ? `<div class="err">${/not found|404/i.test(progress.error) ? tr('The club host runs an older AutoGlow. Update it to see who improved.') : esc(progress.error)}</div>` : '';
    pg.innerHTML = `${head()}${note}${strip(list, sel)}${hero(sel, list)}<div id="detail" style="min-height:${tall}px"></div>`;
    const st = root.querySelector('.strip');
    st.scrollLeft = left;
    if (fresh) { const on = st.querySelector('.pick.on'); if (on) st.scrollLeft = on.offsetLeft - st.offsetLeft - 40; }
    pics.fill(root);
    renderDetail(mine);
  }

  // --- The picked player's game in detail ------------------------------------------------------
  async function renderDetail(mine) {
    const box = root.getElementById('detail');
    const sel = current;
    if (!box || !sel) return;
    const top = `<div class="ph2"><h2>${tr('Where {name} can improve', { name: esc(shortOf(sel.p)) })}</h2><div class="r">${subtabs(PERIODS.map(([k, n]) => [k, tr(n)]), view.period, 'period')}</div></div>`;
    const key = `${sel.p.id}|${view.period}`;
    const draws = [];
    let html;
    try {
      let c = coaches.get(key);
      if (!c) {
        box.innerHTML = `${top}<div class="card muted">${tr('Loading…')}</div>`;
        c = await api(`coach?id=${encodeURIComponent(sel.p.id)}&period=${view.period}`);
        coaches.set(key, c);
      }
      html = c.totals.games ? `<div class="cols">${standing(c)}${practise(c)}</div><div class="cols">${heatCard(c, draws)}${doublesCard(c)}</div>${legsCard(c)}${trendCard(c)}`
        : `<div class="card muted">${tr('No games in this period.')}</div>`;
    } catch (e) {
      html = `<div class="err">${esc(e.message)}</div>`;
    }
    if (mine !== seq || current !== sel) return;
    box.innerHTML = top + html;
    box.style.minHeight = '';
    for (const d of draws) d();
  }

  // ---------------------------------------------------------------------------
  // One member
  // ---------------------------------------------------------------------------
  const PERIODS = [['season', 'This year'], ['month', 'This month'], ['all', 'All time']];
  const NO_DARTS = () => tr('Dart detail starts with games played from AutoGlow v0.47.0 on: every dart is saved with where it landed.');

  /** You against the club, one row per skill; rel > 0 = stronger than the club */
  function skills(c) {
    const t = c.totals, cl = c.club, dt = c.detail, legs = dt.legs || {};
    // [label, yours, club's, decimals, unit, lower is better, drill for it, what it is]
    return [
      ['Average', t.average, cl.average, 1, '', false, 'scoring20'],
      ['First 9', t.first9, cl.first9, 1, '', false, 'scoring20'],
      ['Checkout', t.checkout_pct, cl.checkout_pct, 1, '%', false, 'ladder'],
      ['Trebles hit', t.treble_pct, cl.treble_pct, 1, '%', false, 'scoring20'],
      ['Grouping', t.spread, cl.spread, 0, ' mm', true, 'grouping', 'Half your darts land this close to their centre. Smaller is better.'],
      ['Stray darts', dt.scoring.stray_pct, cl.stray_pct, 0, '%', true, 'grouping', 'Scoring darts under 10 points, like the 1 or 5 beside the 20. Fewer is better.'],
      ['Darts to a double', legs.to_double, cl.to_double, 1, '', true, 'scoring20', 'Darts in a 501 leg before the first dart at a double. Fewer is better.'],
      ['Won with the throw', legs.on_throw && legs.on_throw.pct, cl.hold_pct, 0, '%', false, 'scoring20', 'Legs you win when you throw first.'],
    ].map(([label, you, club, d, unit, low, drill, what]) => {
      const ok = num(you) && num(club) && club > 0;
      return { label, you, club, d, unit, low, drill, what, ok, rel: ok ? (low ? club - you : you - club) / club : 0 };
    });
  }
  const val = (v, d, unit) => (num(v) ? `${v.toFixed(d)}${unit}` : '–');

  function standing(c) {
    const line = (k) => {
      const w = Math.min(50, (Math.abs(k.rel) / 0.3) * 50);
      const tip = k.what ? ` title="${tr(k.what)}"` : '';
      return `<div class="sk${k.ok ? '' : ' na'}"${tip}><span class="l">${tr(k.label)}</span><span class="num v">${val(k.you, k.d, k.unit)}</span>
        <span class="bar">${k.ok && w >= 1 ? `<i class="${k.rel >= 0 ? 'up' : 'down'}" style="width:${w.toFixed(1)}%"></i>` : ''}</span>
        <span class="c">${num(k.club) ? tr('club {v}', { v: val(k.club, k.d, k.unit) }) : ''}</span></div>`;
    };
    return `<div class="card"><h3>${tr('Where you stand')}</h3>
      <div class="sk hd"><span></span><span>${tr('You')}</span><span class="ax"><span>${tr('weaker')}</span><span>${tr('stronger')}</span></span><span>${tr('Club')}</span></div>
      ${skills(c).map(line).join('')}
      ${c.club.members ? '' : `<p class="muted small">${tr('The club numbers need members with {n} or more games.', { n: 3 })}</p>`}</div>`;
  }

  /**
   * When the coach's own tips find nothing (a player near or above the club everywhere), there is
   * still something to work on: the doubles that hardly ever hit, and the skill furthest behind.
   */
  function ownTips(c) {
    const out = [];
    const d = c.detail.doubles;
    const weak = (d.by_double || []).filter(r => r.attempts >= 8 && num(r.pct) && num(d.pct) && r.pct <= d.pct / 2).slice(0, 3);
    if (weak.length) {
      out.push({ kind: 'work', drill: 'bobs27', title: tr('{list}: your weak doubles', { list: weak.map(r => r.label).join(', ') }),
        text: tr('{list}, against {pct}% on all your doubles. Leave yourself other doubles in a match, and practise these.', { list: weak.map(r => `${r.label} ${r.hits}/${r.attempts}`).join(', '), pct: fmt(d.pct, 0) }) });
    }
    const ks = skills(c).filter(k => k.ok).sort((a, b) => a.rel - b.rel);
    const k = ks[0];
    if (k && !(weak.length && k.label === 'Checkout')) {
      out.push({ kind: 'work', drill: k.drill, title: tr('Most to gain: {label}', { label: tr(k.label) }),
        text: tr(k.rel < 0 ? '{you}, the club {club}. Of your numbers, this one is furthest behind.' : '{you}, the club {club}. You are ahead everywhere; this is where you are closest to the rest.', { you: val(k.you, k.d, k.unit), club: val(k.club, k.d, k.unit) }) });
    }
    return out;
  }

  function practise(c) {
    const tips = c.tips || [];
    let work = tips.filter(t => t.kind === 'work');
    const good = tips.filter(t => t.kind === 'strength');
    if (!work.length) work = ownTips(c);
    const card = (t) => {
      const dr = DRILLS[t.drill];
      return `<div class="tipc${t.kind === 'strength' ? ' good' : ''}"><span class="ic">${t.kind === 'strength' ? ICON.star : ICON.target}</span><div>
        <b>${esc(coachText(t.title))}</b><p>${esc(coachText(t.text))}</p>
        ${dr ? `<div class="drill"><b>${tr('Practise')}: ${esc(tr(dr[0]))}.</b> ${esc(tr(dr[1]))}</div>` : ''}</div></div>`;
    };
    const empty = !work.length && !good.length;
    return `<div class="card"><h3>${tr('What to practise')}</h3>
      ${empty ? `<p class="muted">${c.detail.darts ? tr('Nothing stands out yet. The coach needs a few more games with darts to compare.') : NO_DARTS()}</p>` : ''}
      ${work.map(card).join('')}${good.length ? `<div class="sect">${tr('Keep it up')}</div>${good.map(card).join('')}` : ''}</div>`;
  }

  // --- The board ------------------------------------------------------------------------------
  const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
  const R = { bull: 6.35, b25: 15.9, tIn: 99, tOut: 107, dIn: 162, dOut: 170 };
  const at = (r, deg) => [r * Math.sin(deg * Math.PI / 180), -r * Math.cos(deg * Math.PI / 180)];
  function wedge(r1, r2, a0, a1) {
    const [x1, y1] = at(r2, a0), [x2, y2] = at(r2, a1), [x3, y3] = at(r1, a1), [x4, y4] = at(r1, a0);
    return `M${x1.toFixed(2)},${y1.toFixed(2)}A${r2},${r2} 0 0 1 ${x2.toFixed(2)},${y2.toFixed(2)}L${x3.toFixed(2)},${y3.toFixed(2)}A${r1},${r1} 0 0 0 ${x4.toFixed(2)},${y4.toFixed(2)}Z`;
  }
  /** The board in mm (viewBox -200..200); doubleFill(n) may colour a double */
  function boardSvg(doubleFill) {
    let s = '';
    ORDER.forEach((n, i) => {
      const a0 = i * 18 - 9, a1 = a0 + 18, odd = i % 2;
      s += `<path d="${wedge(R.b25, R.tIn, a0, a1)}" class="b-s${odd}"/><path d="${wedge(R.tOut, R.dIn, a0, a1)}" class="b-s${odd}"/><path d="${wedge(R.tIn, R.tOut, a0, a1)}" class="b-r${odd}"/>`;
      const fill = doubleFill && doubleFill(n);
      s += `<path d="${wedge(R.dIn, R.dOut, a0, a1)}" class="b-r${odd}"${fill ? ` style="fill:${fill}"` : ''}/>`;
      const [tx, ty] = at(184, i * 18);
      s += `<text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" class="b-num" text-anchor="middle" dominant-baseline="central">${n}</text>`;
    });
    const bull = doubleFill && doubleFill(25);
    s += `<circle r="${R.b25}" class="b-r1"/><circle r="${R.bull}" class="b-r0"${bull ? ` style="fill:${bull}"` : ''}/>`;
    return `<svg viewBox="-200 -200 400 400" aria-hidden="true">${s}</svg>`;
  }
  const RAMP = (() => {
    const stops = [[0, [20, 184, 166]], [0.55, [250, 204, 21]], [1, [244, 63, 94]]];
    return Array.from({ length: 256 }, (_, i) => {
      const t = i / 255;
      const k = t > stops[1][0] ? 1 : 0;
      const [t0, c0] = stops[k], [t1, c1] = stops[k + 1], f = (t - t0) / (t1 - t0);
      return c0.map((c, j) => Math.round(c + (c1[j] - c) * f));
    });
  })();
  /** Hit rates: red (poor) → amber → teal (good), t = 0..1 */
  function goodCss(t) {
    t = Math.max(0, Math.min(1, t));
    const S = [[0, [244, 63, 94]], [0.5, [250, 204, 21]], [1, [20, 184, 166]]];
    const k = t > 0.5 ? 1 : 0, [t0, c0] = S[k], [t1, c1] = S[k + 1], f = (t - t0) / (t1 - t0);
    return `rgb(${c0.map((c, j) => Math.round(c + (c1[j] - c) * f)).join(',')})`;
  }
  const toPx = (W, x, y) => [((x * 170) + 200) / 400 * W, ((-y * 170) + 200) / 400 * W];
  /** Soft blobs that add up, coloured with the ramp; single dots while there are few darts */
  function drawHeat(canvas, points) {
    const W = canvas.width, ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, W, W);
    if (points.length < 40) {
      for (const [x, y] of points) {
        const [px, py] = toPx(W, x, y);
        ctx.beginPath();
        ctx.arc(px, py, 4.2, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(45, 212, 191, .9)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,.55)';
        ctx.stroke();
      }
      return;
    }
    const off = document.createElement('canvas');
    off.width = off.height = W;
    const o = off.getContext('2d');
    const rad = W * (points.length > 600 ? 0.028 : 0.04);
    for (const [x, y] of points) {
      const [px, py] = toPx(W, x, y);
      const g = o.createRadialGradient(px, py, 0, px, py, rad);
      g.addColorStop(0, 'rgba(0,0,0,.22)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      o.fillStyle = g;
      o.fillRect(px - rad, py - rad, rad * 2, rad * 2);
    }
    const img = o.getImageData(0, 0, W, W), px = img.data;
    let max = 1;
    for (let i = 3; i < px.length; i += 4) if (px[i] > max) max = px[i];
    for (let i = 0; i < px.length; i += 4) {
      const a = px[i + 3] / max;
      if (a < 0.04) { px[i + 3] = 0; continue; }
      const c = RAMP[Math.round(a * 255)];
      px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2];
      px[i + 3] = Math.round(Math.min(1, 0.25 + a) * 215);
    }
    ctx.putImageData(img, 0, 0);
  }

  function heatCard(c, draws) {
    const d = c.detail;
    if (!d.heat || !d.heat.length) return `<div class="card"><h3>${tr('Where your darts land')}</h3><p class="muted">${NO_DARTS()}</p></div>`;
    // Half the scoring darts sit inside the dashed ellipse around their centre near T20
    let marks = '';
    if (d.spread) {
      const cx = d.drift ? d.drift.x : 0, cy = -103 - (d.drift ? d.drift.y : 0);
      marks += `<ellipse cx="${cx}" cy="${cy}" rx="${d.spread.x * 1.1774}" ry="${d.spread.y * 1.1774}" class="ell"/>`;
    }
    let say = '';
    if (d.aim && d.aim.best) {
      const b = d.aim.best, t20 = (d.aim.targets || []).find(t => t.label === 'T20');
      marks += `<circle cx="${b.x * 170}" cy="${-b.y * 170}" r="10" class="best"/><circle cx="${b.x * 170}" cy="${-b.y * 170}" r="2.5" class="dot"/>`;
      say = b.label === 'T20' || !t20
        ? tr('With your grouping, <b>{best}</b> is the best place to aim: {pts} points per dart.', { best: esc(b.label), pts: fmt(b.points) })
        : tr('With your grouping, aim at <b>{best}</b>: {pts} points per dart, against {t20} at T20.', { best: esc(b.label), pts: fmt(b.points), t20: fmt(t20.points) });
    }
    const id = `heat${draws.length}`;
    draws.push(() => { const cv = root.getElementById(id); if (cv) drawHeat(cv, d.heat); });
    return `<div class="card"><h3>${tr('Where your darts land')}</h3>
      <div class="board">${boardSvg()}<canvas id="${id}" width="640" height="640"></canvas><svg class="top" viewBox="-200 -200 400 400" aria-hidden="true">${marks}</svg></div>
      <div class="legend"><span>${tr('fewer')}</span><i></i><span>${tr('more darts')}</span></div>
      ${say ? `<p class="say">${say}</p>` : ''}
      ${d.spread ? `<p class="muted small" style="text-align:center">${tr('The dashed ring holds half your scoring darts.')}</p>` : ''}</div>`;
  }

  function doublesCard(c) {
    const d = c.detail.doubles;
    if (!d.attempts) return `<div class="card"><h3>${tr('Your doubles')}</h3><p class="muted">${c.detail.darts ? tr('No darts at a double yet (double-out X01 games only).') : NO_DARTS()}</p></div>`;
    const rows = d.by_double || [];
    const byT = Object.fromEntries(rows.map(r => [r.target, r]));
    const fill = n => { const r = byT[n]; return r && r.attempts >= 3 ? goodCss((r.pct || 0) / 50) : null; };
    const list = rows.filter(r => r.attempts >= 1).slice(0, 8).map(r => `<div class="dbl"><b>${esc(r.label)}</b><span class="t"><i style="width:${Math.min(100, (r.pct || 0) * 2)}%;background:${goodCss((r.pct || 0) / 50)}"></i></span><span>${fmt(r.pct, 0)}% · ${r.hits}/${r.attempts}</span></div>`).join('');
    return `<div class="card"><h3>${tr('Your doubles')}</h3>
      <div class="board">${boardSvg(fill)}</div>
      <div class="legend"><span>0%</span><i class="good"></i><span>${tr('50%+ hit')}</span></div>
      <div class="dbls"><div class="sect" style="margin-top:0">${tr('Most needed first')}</div>${list}</div>
      <p class="muted small">${tr('{hits} of {n} darts at a double hit ({pct}%).', { hits: d.hits, n: d.attempts, pct: fmt(d.pct, 0) })}</p></div>`;
  }

  /**
   * A leg in two halves (darts to reach a double, then darts to close it out), against the club;
   * legs with and against the throw; and how often a visit that starts on a finish finishes.
   */
  function legsCard(c) {
    const L = c.detail.legs || {}, cl = c.club, s = c.detail.scoring;
    const ranges = c.detail.finish_range || [];
    if (!L.legs && !ranges.some(r => r.visits)) return '';
    const you = [L.to_double, L.closing], club = [cl.to_double, cl.closing];
    const total = a => (num(a[0]) ? a[0] + (num(a[1]) ? a[1] : 0) : null);
    const max = Math.max(total(you) || 0, total(club) || 0) || 1;
    const bar = (label, a) => (total(a) === null ? '' : `<div class="lb"><span class="l">${label}</span><span class="t">
        <i class="a" style="width:${(a[0] / max * 100).toFixed(1)}%">${fmt(a[0], 0)}</i>${num(a[1]) ? `<i class="b" style="width:${(a[1] / max * 100).toFixed(1)}%">${fmt(a[1], 0)}</i>` : ''}</span>
        <span class="num v">${fmt(total(a), 0)}</span></div>`);
    const bars = bar(tr('You'), you) + bar(tr('Club'), club);
    const pctOf = (v, d = 0) => (num(v) ? `${v.toFixed(d)}%` : '–');
    const clubHint = v => (num(v) ? tr('club {v}', { v: pctOf(v) }) : '');
    const side = (o, clubV) => (o && o.played ? `${clubHint(clubV)}${num(o.first9) ? ` · ${tr('first 9 {v}', { v: fmt(o.first9, 1) })}` : ''}` : tr('needs {n} legs', { n: 5 }));
    const tiles = `<div class="tiles">
      <div class="tile"><small>${tr('Legs in 15 darts or fewer')}</small><b>${pctOf(L.in15_pct)}</b><span>${L.legs ? clubHint(cl.in15_pct) || tr('{n} of {total} legs', { n: L.in15, total: L.legs }) : ''}</span></div>
      <div class="tile"><small>${tr('Won with the throw')}</small><b>${pctOf(L.on_throw && L.on_throw.pct)}</b><span>${side(L.on_throw, cl.hold_pct)}</span></div>
      <div class="tile"><small>${tr('Won against the throw')}</small><b>${pctOf(L.against && L.against.pct)}</b><span>${side(L.against, cl.break_pct)}</span></div>
      <div class="tile"><small>${tr('Stray darts per leg')}</small><b>${fmt(s.stray_per_leg, 1)}</b><span>${num(s.stray_pct) ? tr('{v} of scoring darts', { v: pctOf(s.stray_pct) }) : ''}</span></div>
      <div class="tile"><small>${tr('Trebles per leg')}</small><b>${fmt(s.trebles_per_leg, 1)}</b><span>${tr('while scoring')}</span></div></div>`;
    const clubR = cl.range_pct || [];
    const rows = ranges.map((r, i) => `<div class="rg"><b>${esc(r.label)}</b><span class="t">${num(r.pct) ? `<i style="width:${Math.min(100, r.pct)}%"></i>` : ''}${num(clubR[i]) ? `<em style="left:${Math.min(100, clubR[i])}%" title="${esc(clubHint(clubR[i]))}"></em>` : ''}</span>
        <span>${r.visits ? `${pctOf(r.pct)} · ${r.finished}/${r.visits}` : '–'}</span></div>`).join('');
    return `<div class="card legs"><h3>${tr('How your legs go')}</h3><div class="legs-in"><div>
      ${bars ? `<div class="sect" style="margin-top:0">${tr('Darts per 501 leg')}</div>${bars}
        <div class="legend lg"><b class="a"></b>${tr('to reach a double')}<b class="b"></b>${tr('from there until the leg is won')}</div>` : `<p class="muted">${tr('The leg bars need {n} legs of 501 that reach a double.', { n: 5 })}</p>`}
      ${tiles}</div>
      <div><div class="sect" style="margin-top:0">${tr('Visits that start on a finish')}</div>${rows}
        <div class="legend lg"><b class="you"></b>${tr('checked out')}<em></em>${tr('club')}</div></div></div></div>`;
  }

  function trendCard(c) {
    const unit = c.trend.unit;
    const pts = (c.trend.points || []).filter(p => num(p.average));
    let chart;
    if (pts.length < 2) chart = `<p class="muted">${pts.length ? tr('The line starts with the second game.') : tr('No games in this period.')}</p>`;
    else {
      const W = 900, H = 200, L = 36, Rr = 10, T = 10, B = 22;
      const vals = pts.map(p => p.average);
      const lo = Math.max(0, Math.floor((Math.min(...vals) - 5) / 10) * 10), hi = Math.ceil((Math.max(...vals) + 5) / 10) * 10;
      const x = i => L + (i / (pts.length - 1)) * (W - L - Rr);
      const y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo || 1));
      const ticks = [lo, (lo + hi) / 2, hi];
      chart = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${tr('Average')}">
        ${ticks.map(t => `<line x1="${L}" x2="${W - Rr}" y1="${y(t)}" y2="${y(t)}" class="gl"/><text x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${+t.toFixed(1)}</text>`).join('')}
        <polyline class="ln" points="${pts.map((p, i) => `${x(i).toFixed(1)},${y(p.average).toFixed(1)}`).join(' ')}"/>
        ${pts.map((p, i) => `<circle class="pt" cx="${x(i).toFixed(1)}" cy="${y(p.average).toFixed(1)}" r="3.5"><title>${fmt(p.average, 1)} · ${esc(when(p.at))}</title></circle>`).join('')}
        <text x="${L}" y="${H - 5}">${esc(when(pts[0].at))}</text><text x="${W - Rr}" y="${H - 5}" text-anchor="end">${esc(when(pts[pts.length - 1].at))}</text></svg>`;
    }
    const per = c.trend.per_30_days;
    const pace = num(per) && pts.length >= 3 ? `<p class="muted">${Math.abs(per) < 0.1 ? tr('Your average holds steady.') : tr(per > 0 ? 'At this pace your average goes up {n} a month.' : 'At this pace your average goes down {n} a month.', { n: Math.abs(per).toFixed(1) })}</p>` : '';
    const m = c.month;
    const fresh = !m.this.games; // nothing played this month yet: last month's numbers on their own
    const tile = (k, label, d, unit, low) => {
      if (fresh) return `<div class="tile"><small>${tr(label)}</small><b>${val(m.last[k], d, unit)}</b></div>`;
      const a = m.this[k], b = m.last[k];
      const diff = num(a) && num(b) ? a - b : null;
      const good = diff !== null && (low ? diff < 0 : diff > 0);
      const dl = diff === null || Math.abs(diff) < 0.05 ? '' : `<b class="${good ? 'up' : 'down'}" style="font-size:16px;font-family:var(--sans);font-weight:800"> ${diff > 0 ? '▲' : '▼'} ${Math.abs(diff).toFixed(d)}</b>`;
      return `<div class="tile"><small>${tr(label)}</small><b>${num(a) ? `${a.toFixed(d)}${unit}` : '–'}</b>${dl}<span>${num(b) ? tr('last month {v}', { v: `${b.toFixed(d)}${unit}` }) : tr('no games last month')}</span></div>`;
    };
    const per_unit = { game: 'Average per game', week: 'Average per week', month: 'Average per month' }[unit] || 'Average';
    return `<div class="card"><h3>${tr(per_unit)}</h3><div class="trend">${chart}</div>${pace}
      ${!m.this.games && !m.last.games ? '' : `<div class="sect">${tr(fresh ? 'Last month' : 'This month')}</div>`}${!m.this.games && !m.last.games ? '' : `<div class="tiles" style="margin-top:0">${tile('average', 'Average', 1, '')}${tile('first9', 'First 9', 1, '')}${tile('checkout_pct', 'Checkout', 1, '%')}${tile('spread', 'Grouping', 0, ' mm', true)}</div>`}</div>`;
  }

  // ---------------------------------------------------------------------------
  // Clicks
  // ---------------------------------------------------------------------------
  root.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const v = el.dataset.v;
    if (el.dataset.act === 'pick') return pick(v);
    if (el.dataset.act === 'days') { view.days = Number(v); return render(false); }
    if (el.dataset.act === 'period') { view.period = v; return renderDetail(seq); }
  });

  window.agI18n.onChange(() => { labelNav(); if (isOpen()) render(false); });
  window.addEventListener('popstate', sync);
  window.addEventListener('hashchange', sync);
  window.addEventListener('resize', () => { if (isOpen()) placePage(); });
  setInterval(() => {
    if (!document.body) return;
    placeNav();
    if (isOpen() !== pageHost.isConnected || (isOpen() && shown !== location.hash)) sync();
    if (isOpen()) placePage();
  }, 500);
})();
