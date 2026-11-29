// AutoGlow Club Stats on a TV: the words and number formats in English or German. A TV has no
// language switch of its own, so the Club Stats page sets it (auto: the TV browser's language).
// Keys are the English text, like web/js/i18n and the Bridge extension, so all use the same words.

const DE = {
  // Frame
  'Club Stats': 'Clubstatistik',
  'Leaderboard': 'Rangliste',
  'Player of the month': 'Spieler des Monats',
  'Spotlight': 'Im Rampenlicht',
  'Club records': 'Clubrekorde',
  'Rivalry': 'Rivalität',
  'On fire': 'In Topform',
  'The club in numbers': 'Der Club in Zahlen',
  'Where the club hits': 'Wo der Club trifft',
  'Recent results': 'Letzte Ergebnisse',
  'Milestones': 'Meilensteine',
  'Fun stats': 'Kuriose Statistik',
  'Reconnecting…': 'Verbinde neu…',
  'Play the first games – the numbers show up here': 'Spielt die ersten Partien – hier erscheinen die Zahlen',
  'Nothing to show yet': 'Noch nichts zu zeigen',
  // Periods
  'Today': 'Heute',
  'This week': 'Diese Woche',
  'All time': 'Gesamt',
  'Season {}': 'Saison {}',
  'Last 30 days': 'Letzte 30 Tage',
  // Stats
  'Average': 'Average',
  'First 9 average': 'First-9-Average',
  'Checkout rate': 'Checkout-Quote',
  'Win rate': 'Siegquote',
  '180s': '180er',
  '140+ visits': '140+ Aufnahmen',
  '100+ visits': '100+ Aufnahmen',
  'Highest checkout': 'Höchstes Checkout',
  'Best leg': 'Bestes Leg',
  'Club rating': 'Club-Rating',
  'Treble rate': 'Triple-Quote',
  'Double rate': 'Doppel-Quote',
  'Games played': 'Gespielte Partien',
  'Games': 'Partien',
  'Wins': 'Siege',
  'Legs': 'Legs',
  'Rating': 'Rating',
  'Best average': 'Bester Average',
  'Best first 9': 'Bester First-9-Average',
  'Best checkout rate': 'Beste Checkout-Quote',
  'Best win rate': 'Beste Siegquote',
  'Most 180s': 'Die meisten 180er',
  'Most 140+': 'Die meisten 140+',
  'Most 100+': 'Die meisten 100+',
  'Best treble rate': 'Beste Triple-Quote',
  'Best double rate': 'Beste Doppel-Quote',
  'Most games': 'Die meisten Partien',
  'Rating gain': 'Rating-Plus',
  'darts': 'Darts',
  'times': 'mal',
  'games': 'Partien',
  'Form': 'Form',
  'Last {} games': 'Letzte {} Partien',
  'Where {} hits': 'Wo {} trifft',
  '{} darts': '{} Darts',
  // Records
  'Fewest darts · 501': 'Wenigste Darts · 501',
  'Most 180s in a match': 'Die meisten 180er in einer Partie',
  'Best match average': 'Bester Average einer Partie',
  'Best first 9 in a match': 'Bester First-9 einer Partie',
  'Longest win streak': 'Längste Siegesserie',
  'NEW': 'NEU',
  // Rivalry, fire
  'Last {}': 'Letzte {}',
  '{} games played': '{} Partien gespielt',
  'Rating climber': 'Rating-Aufsteiger',
  'Win streak': 'Siegesserie',
  'Average up': 'Average-Sprung',
  'wins in a row': 'Siege in Folge',
  // Counters
  'Darts thrown': 'Geworfene Darts',
  'Checkouts': 'Checkouts',
  'Legs played': 'Gespielte Legs',
  'Ton+ visits': 'Aufnahmen 100+',
  '+{} today': '+{} heute',
  'Most hit': 'Am häufigsten',
  // Milestones
  '{} games': '{} Partien',
  'First 180': 'Erste 180',
  '{} × 180': '{} × 180',
  'First ton-plus checkout ({})': 'Erstes Checkout über 100 ({})',
  'Done': 'Geschafft',
  // Fun
  'Bed & breakfast': 'Bed & Breakfast',
  'A visit of exactly 26 – the classic 20, 1, 5': 'Eine Aufnahme von genau 26 – der Klassiker 20, 1, 5',
  'Shanghai': 'Shanghai',
  'Single, double and treble of one number in one visit': 'Single, Doppel und Triple einer Zahl in einer Aufnahme',
  'Three in a bed': 'Drei in einem Bett',
  'All three darts in the same double or treble': 'Alle drei Darts im selben Doppel oder Triple',
  'Off the board': 'Daneben',
  'Darts that missed the board': 'Darts, die das Board verfehlt haben',
  'Bust king': 'Bust-König',
  'Busted visits': 'Überworfene Aufnahmen',
  'Madhouse': 'Madhouse',
  'Legs finished on double 1': 'Legs auf Doppel 1 beendet',
  'Double trouble': 'Doppel-Drama',
  'Most darts at a double in one leg': 'Die meisten Darts aufs Doppel in einem Leg',
  'Marathon leg': 'Marathon-Leg',
  'Most darts needed to win a leg': 'Die meisten Darts für ein gewonnenes Leg',
  'Wrong neighbour': 'Falscher Nachbar',
  'Single 1s and 5s – right next to the 20': 'Einfache 1en und 5en – direkt neben der 20',
  'Bullseye club': 'Bullseye-Club',
  'Bullseyes hit': 'Getroffene Bullseyes',
  'Bag of nuts': 'Bag of Nuts',
  'A visit of exactly 45': 'Eine Aufnahme von genau 45',
  'Night owl': 'Nachteule',
  'The latest game of the night': 'Die späteste Partie der Nacht',
  'Bullseyes': 'Bullseyes',
  'Busts': 'Busts',
  'Shanghais': 'Shanghais',
  // Ticker
  'New record': 'Neuer Rekord',
  'Result': 'Ergebnis',
  'Milestone': 'Meilenstein',
  'Leader': 'Spitze'
};

let lang = 'en';
export function setLang(l) {
  lang = l === 'de' || (l !== 'en' && /^de\b/i.test((navigator.languages && navigator.languages[0]) || navigator.language || '')) ? 'de' : 'en';
  document.documentElement.lang = lang;
  return lang;
}
export const isDe = () => lang === 'de';

// t('Last {} games', 10): the text in the language, {} filled in order
export function t(en, ...args) {
  const s = (lang === 'de' && DE[en]) || en;
  let i = 0;
  return s.replace(/\{\}/g, () => String(args[i++] ?? ''));
}

const locale = () => (lang === 'de' ? 'de-DE' : 'en-GB');

// A number with the language's separators: 1,234.5 or 1.234,5
export function fmt(v, places = 0) {
  const n = Number(v) || 0;
  try {
    return n.toLocaleString(locale(), { minimumFractionDigits: places, maximumFractionDigits: places });
  } catch (err) {
    return n.toFixed(places);
  }
}

export function monthName(ts) {
  try { return new Date(ts * 1000).toLocaleDateString(locale(), { month: 'long' }); } catch (err) { return ''; }
}

export function day(ts) {
  try { return new Date(ts * 1000).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' }); } catch (err) { return ''; }
}

export function time(ts) {
  try { return new Date(ts * 1000).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }); } catch (err) { return ''; }
}

export function today() {
  try { return new Date().toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' }); } catch (err) { return ''; }
}

export function clock() {
  try { return new Date().toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }); } catch (err) { return ''; }
}

// A period's name: This week, November, Season 2026, All time
export function periodName(period, from) {
  if (period === 'today') return t('Today');
  if (period === 'week') return t('This week');
  if (period === 'month' || period === 'last_month') return monthName(from || Date.now() / 1000);
  if (period === 'season') return t('Season {}', new Date((from || Date.now() / 1000) * 1000).getFullYear());
  return t('All time');
}
