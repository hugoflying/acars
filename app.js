'use strict';
{
const $ = id => document.getElementById(id);
const form = $('form'), input = $('q'), clear = $('clear'), types = $('types'), statusEl = $('status'), recent = $('recent'), flight = $('flight'), list = $('list'), more = $('more');
const foot = $('foot'), hero = $('hero'), bar = $('bar'), root = document.documentElement;
const followed = $('followed'), star = $('follow'), pill = $('pill');

// Appli installée sur iPhone : ne jamais toucher à l'adresse. Avec iOS 26, chaque changement
// (pushState / replaceState) fait revenir le dégradé flou sous la barre d'état.
const setUrl = q => { if (window.ACARS_API || navigator.standalone === true) return; history.replaceState(null, '', q ? '?q=' + encodeURIComponent(q) : location.pathname); };

/* ---------- Lecture des messages ---------- */

// Retire les en-têtes techniques, sans toucher au contenu.
function clean(text) {
  let t = text.replace(/\r\n?/g, '\n').replace(/[^\S\n]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  if (/^\/[A-Z0-9]{7}\.TI2\//.test(t)) t = t.replace(/^\/[A-Z0-9]{7}\.TI2\//, '').replace(/[0-9A-F]{4}$/, '');
  t = t.replace(/^(QU|01)[A-Z0-9]{5,8}~1([A-Z]{3}\d{8})?\s*/, '');               // adresse réseau en première ligne
  return t.replace(/^(- )?#(M\d|T\d)B?/, '').trim();
}

// Affichage des messages à plusieurs lignes : lignes, indentation et colonnes d'origine.
// Seul le décalage commun (une tabulation, 8 caractères) est ramené à 2 pour tenir sur un téléphone.
const TITLE = /^\S{3,4} ((ARR|DEP)\w* )?ATIS\b|^METAR\b|^TAF\b/;
function layout(text) {
  const raw = text.split('\n').map(l => { let o = ''; for (const c of l) o += c === '\t' ? ' '.repeat(8 - o.length % 8) : c; return o.trimEnd(); });
  const pads = raw.slice(1).filter(Boolean).map(l => l.search(/\S/));
  const common = pads.length ? Math.min(...pads) : 0, cut = Math.max(0, common - 2);
  return raw.map((l, i) => {
    const t = l.trim();
    return { text: t, pad: t && i ? l.search(/\S/) - cut : 0, strong: /^\/[A-Z][A-Z ]+$/.test(t) || !i && TITLE.test(t) };
  });
}

// Vrai si le message contient du texte écrit : des mots, pas seulement des chiffres ou des codes.
function readable(t) {
  const up = t.toUpperCase();
  if (/\bWEATHER REPORT\b/.test(up)) return false;                      // bulletins météo : non voulus
  if (/\b(METAR|SPECI|TAF|SIGMET|NOTAM|ATIS)\b/.test(up) && /\s/.test(up)) return true;
  if (/^[A-Z]{6,14}[.!?]?$/.test(up)) return true;                      // un seul mot : THANKS
  if (!/\s/.test(t)) return false;
  if (/LOAD ?SHEET|FINAL WEIGHTS|\bZFW\b|\b(PSGRS|PAX)\b[\s\S]*\bCREW\b/.test(up)) return true;
  // Un mot est entouré d'espaces ou de virgules : « VENER » dans « 30.0/VENER /MOP-07 » n'en est pas un.
  const words = up.split(/[\s,]+/).map(w => w.replace(/^[^A-Z0-9]+|[.:;!?)]+$/g, '')).filter(w => /^[A-Z']{3,14}$/.test(w) && /[AEIOUY]/.test(w) && !/^(ETA|ETD|FOB|ALT|UTC|DEP|DES|POS|GS|CAS|SAT|TAS|LAT|LON)$/.test(w));
  // Les mots doivent peser assez lourd : écarte les reports de position, presque tout en chiffres.
  if (words.join('').length / t.replace(/\s/g, '').length < .25) return false;
  return words.length >= 3 || words.filter(w => w.length >= 4).length >= 2;
}

// Out / Off / On / In : les formats codés connus sont traduits en clair.
const EVENTS = { OUT: 'Départ bloc', OFF: 'Décollage', ON: 'Atterrissage', IN: 'Arrivée bloc' };
const Q = { QP: 'OUT', QQ: 'OFF', QR: 'ON', QS: 'IN' };
const CLOCK = '([01]\\d|2[0-3])([0-5]\\d)';
function event(label, t) {
  let m;
  if (Q[label] && (m = new RegExp(`^[A-Z]{4}[A-Z]{4}${CLOCK}`).exec(t))) return [EVENTS[Q[label]], `${m[1]}:${m[2]}`, /QP|QQ/.test(label) ? t.slice(0, 4) : t.slice(4, 8)];
  if ((m = /^-*(OUT|OFF|ON|IN)N? ?(?:REPORT|RPT)\b/.exec(t))) {
    const h = new RegExp(`\\b${m[1]} ${CLOCK}`).exec(t.slice(m[0].length));
    const out = m[1] === 'OUT' || m[1] === 'OFF';
    const ap = (out ? /\b(?:DEP|FROM|ORIG)[ :/]+([A-Z]{4})\b/ : /\b(?:ARR|DEST|DES|TO)[ :/]+([A-Z]{4})\b/).exec(t);
    if (h) return [EVENTS[m[1]], `${h[1]}:${h[2]}`, ap ? ap[1] : ''];
  }
  return null;
}

// Report automatique (label 16) : « heure,altitude,ETA,carburant,position ». Seule l'ETA est gardée.
function etaOf(label, t) {
  const m = label === '16' && new RegExp(`^\\d{4,6},\\d*,${CLOCK},\\s*\\d*,`).exec(t);
  return m ? `${m[1]}:${m[2]}` : '';
}

// Types, déduits du label et du texte. La première règle qui correspond l'emporte.
const TYPES = [
  ['Chargement', (l, t) => /LOAD ?SHEET|\bZFW\b|FINAL WEIGHTS|\b(PSGRS|PAX)\b[\s\S]*\bCREW\b/.test(t)],
  ['Météo', (l, t) => l === 'A9' || /\b(METAR|TAF|SIGMET|SPECI|ATIS|QNH)\b/.test(t)],
  ['ATC', (l, t) => /^(A1|B1|A2|B2|A3|B3|A4|B4)$/.test(l) || /\b(CLRD|CLEARED|SQUAWK|CTOT|SLOT)\b/.test(t)],
  ['Retard', (l, t) => /\b(DELAY|DELAYED|DLA|DLY|PLTDLA|LATE)\b/.test(t)],
  ['Technique', (l, t) => /\b(FAULT|FAIL|FAILED|INOP|MEL|ACMS|MAINT|MAINTENANCE)\b/.test(t) || /^#?CFB/.test(t)],
];

// Les longs messages partent en blocs de 220 caractères : lettres de bloc consécutives vers l'avion (C, D, E…),
// dernière lettre du numéro de message vers le sol (M30A, M30B…). Les blocs sont remis bout à bout.
const HEAD = /^(QU|01)[A-Z0-9]{5,8}~1/;
const after = c => c === 'Z' ? 'A' : String.fromCharCode(c.charCodeAt(0) + 1);
function join(raw) {
  const uniq = new Map();
  for (const m of raw) {
    const k = [m.tail, m.dir, m.label, m.block, m.no, m.text.replace(/\s+/g, ' ').trim()].join('|');
    const o = uniq.get(k);
    if (!o || Math.abs(Date.parse(o.at) - Date.parse(m.at)) > 180000) uniq.set(o ? k + m.id : k, m);
  }
  const all = [...uniq.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)), used = new Set(), out = [];
  for (const m of all) {
    if (used.has(m)) continue;
    let text = m.text, last = m;
    while (last.text.length >= 210 && last.text.length <= 225) {
      const up = last.dir === 'uplink', id = up ? last.block : last.no;
      if (!/[A-Z]$/.test(id || '')) break;
      const want = id.slice(0, -1) + after(id.slice(-1));
      const next = all.find(n => !used.has(n) && n !== last && n.tail === last.tail && n.dir === last.dir && n.label === last.label
        && (up ? n.block : n.no) === want && !(up && HEAD.test(n.text)) && Date.parse(n.at) >= Date.parse(last.at) - 5000 && Date.parse(n.at) - Date.parse(last.at) < 60000);
      if (!next) break;
      used.add(next); text += next.text; last = next;
    }
    out.push(last === m ? m : { ...m, text });
  }
  return out;
}

// Vol en cours : le plus récent des messages qui portent un numéro de vol, s'il n'est pas trop vieux.
function mainOf(raw) {
  const top = raw[0], f = raw.find(m => m.flight);
  return f && Date.parse(top.at) - Date.parse(f.at) < 3 * 3600000 ? f : top;
}

// « 07:14 » reçu à l'instant t → date complète (passe minuit si besoin).
function moment(hhmm, t) {
  const [h, m] = hhmm.split(':').map(Number), d = new Date(t);
  const at = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m);
  return at < t - 12 * 3600000 ? at + 86400000 : at > t + 12 * 3600000 ? at - 86400000 : at;
}

function build(raw) {
  const texts = [], events = [], etas = new Map();
  for (const m of join(raw.filter(m => m.text))) {
    const t = Date.parse(m.at), label = (m.label || '').toUpperCase(), text = clean(m.text), flat = text.replace(/\s+/g, ' ');
    const e = etaOf(label, text);
    if (e) { const o = etas.get(m.flight); if (!o || t > o.t) etas.set(m.flight, { t, at: moment(e, t) }); continue; }
    const ev = event(label, text);
    if (ev) {
      if (!ev[2] && /^A/.test(ev[0])) ev[2] = m.to || '';               // arrivée : destination du vol
      const at = moment(ev[1], t), key = [m.tail, m.flight, ev[0], ev[1]].join('|');
      if (!events.some(x => x.key === key && Math.abs(x.at2 - at) < 3600000)) events.push({ ...m, t, text, flat, ev, at2: at, key, type: 'Mouvements' });
    } else if (flat) texts.push({ ...m, t, text, flat, label });
  }
  // Un même message est capté par plusieurs stations, parfois coupé : seule la version la plus complète reste.
  texts.sort((a, b) => b.flat.length - a.flat.length);
  const kept = [];
  for (const m of texts) {
    const host = kept.find(x => x.tail === m.tail && x.dir === m.dir && Math.abs(x.t - m.t) < 180000 && (x.flat === m.flat || m.flat.length >= 20 && x.flat.includes(m.flat)));
    if (host) { host.t = Math.min(host.t, m.t); if (m.mine && !host.mine) Object.assign(host, { mine: true, flight: m.flight }); continue; }
    kept.push(m);
  }
  const rows = kept.filter(m => readable(m.text)).map(m => {
    const up = m.text.toUpperCase();
    return { ...m, key: [m.tail, m.dir, m.flat.slice(0, 80)].join('|'), type: (TYPES.find(([, f]) => f(m.label, up)) || ['Autres'])[0] };
  });
  return { rows: rows.concat(events).sort((a, b) => b.t - a.t), etas };
}

// Résumé d'un vol : destination, ETA ou arrivée, dernier message. Sert à la carte et aux avions suivis.
function summary(all, { rows: every, etas }) {
  const raw = own(all), rows = own(every);
  if (!raw.length) return null;
  const m = mainOf(raw), same = raw.filter(r => r.flight === m.flight && r.tail === m.tail);
  const down = rows.find(r => r.ev && r.flight === m.flight && r.tail === m.tail && /Atterrissage|Arrivée/.test(r.ev[0]));
  const last = rows[0];
  return {
    tail: m.tail, flight: m.flight, to: same.find(r => r.to)?.to || '', eta: etas.get(m.flight) || null,
    down: down ? { at: down.at2, name: down.ev[0] } : null,
    last: last ? { t: last.t, who: last.ev ? '' : last.dir === 'uplink' ? 'Sol' : 'Avion', text: last.ev ? `${last.ev[0]} ${last.ev[2] ? last.ev[2] + ' ' : ''}${last.ev[1]} UTC` : last.flat.slice(0, 120) } : null,
  };
}

/* ---------- Données ---------- */
const call = window.ACARS_API || (async params => {
  const r = await fetch('/api/messages?' + new URLSearchParams(params));
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(body.error || 'indisponible'), { wait: body.wait });
  return body;
});
const ERRORS = {
  format: 'Format non reconnu. Exemples : EI-ENF, F-HBAB, RYR6AE, FR6AE.',
  lent: 'Recherche trop longue côté Airframes. Réessayer, ou chercher par immatriculation.',
  quota: 'Limite de requêtes atteinte.',
  cle: 'Accès refusé par Airframes : clé API absente ou invalide.',
  indisponible: 'Airframes ne répond pas. Réessayer dans un instant.',
};
let S = null, run = 0;   // S : recherche affichée ; run : ignore les réponses d'une recherche remplacée

// Charge les 3 derniers jours par tranches, jusqu'à 3 à la fois. L'affichage se remplit au fur et à mesure.
// Par callsign, deux temps : les tranches trouvent l'avion, puis tous ses messages sont chargés par immatriculation,
// car beaucoup de messages du sol n'ont aucun callsign chez Airframes.
// s.todo : étapes restantes, [nom, suite éventuelle, déjà réessayée, immatriculation].
const PAGES = 30;      // requêtes par chargement, pour ménager le quota
async function load() {
  const id = run, s = S;
  let left = PAGES, failed = null;
  s.busy = true; s.error = '';
  render();
  const step = async ([win, before, again, tail]) => {
    let d;
    left--;
    try { d = await call({ q: tail || s.q, ...(win ? { win } : {}), ...(before ? { before } : {}) }); }
    catch (e) {
      if (id !== run) return;
      if (win && e.message === 'lent') { if (again) s.holes += tail ? 0 : 1; else s.todo.push([win, before, true, tail]); return; }   // réessayer une fois, à la fin
      if (win) s.todo.unshift([win, before, again, tail]);
      failed = e;
      return;
    }
    if (id !== run) return;
    if (!s.todo) { s.todo = d.plan.slice(1).map(w => [w]); s.total = d.plan.length; win = d.plan[0]; }
    s.last = Date.now();
    if (!tail) { s.field = d.field; s.ident = d.as || ''; s.as = d.number ? d.as : ''; }
    if (d.next) s.todo.unshift([win, d.next, false, tail]); else if (!tail) s.done++;
    const more = add(s, d.messages, tail);
    if (!tail && s.ident) for (const t of new Set(d.messages.map(m => m.tail).filter(Boolean))) {
      if (!s.tails.includes(t)) { s.tails.push(t); s.todo.unshift(['all', null, false, t]); }
    }
    if (more) {
      s.known = new Set(build(s.raw).rows.map(m => m.key));
      remember(s.q);
      render();
      seen();
    } else progress();
  };
  if (!s.todo) await step([]);
  const lane = async () => { while (id === run && !failed && s.todo?.length && left > 0) await step(s.todo.shift()); };
  await Promise.all([lane(), lane(), lane()]);
  if (id !== run) return;
  if (failed) {
    const e = failed;
    s.bad = e.message === 'format';
    s.error = navigator.onLine === false ? 'Hors ligne. La recherche demande une connexion.' : (ERRORS[e.message] || ERRORS.indisponible) + (e.wait ? ` Réessayer dans ${e.wait} s.` : '');
  }
  s.busy = false;
  render();
}
function progress() {
  if (S.busy && !S.error && !build(S.raw).rows.length) statusEl.textContent = S.total > 1 ? `Recherche de ${S.q} : ${S.done * 72 / S.total} h sur 72` : '';
}
const merge = (a, b) => { const ids = new Set(a.map(m => m.id)); return a.concat(b.filter(m => !ids.has(m.id))).sort((x, y) => Date.parse(y.at) - Date.parse(x.at)); };
// Rattache les messages d'un avion à leur vol ; mine : c'est le callsign recherché. Un message sans callsign prend celui
// qui l'encadre, ou celui du repère le plus proche à moins de 6 h. Sinon son vol reste inconnu.
function ofFlight(air, hits, ident) {
  const marks = new Map();
  for (const m of merge(air, hits)) if (m.flight) { if (!marks.has(m.tail)) marks.set(m.tail, []); marks.get(m.tail).push([Date.parse(m.at), m.flight]); }
  return air.map(m => {
    let flight = m.flight;
    if (!flight) {
      const t = Date.parse(m.at), all = marks.get(m.tail) || [];               // du plus récent au plus ancien
      const next = all.findLast(k => k[0] >= t), prev = all.find(k => k[0] <= t);
      const near = !prev ? next : !next ? prev : t - prev[0] <= next[0] - t ? prev : next;
      const inside = prev && next && prev[1] === next[1] && next[0] - prev[0] < 16 * 3600000;
      if (inside || near && Math.abs(near[0] - t) < 6 * 3600000) flight = near[1];
    }
    return { ...m, flight, mine: flight === ident };
  });
}
const own = raw => raw.filter(m => m.mine !== false);
// Ajoute des messages reçus. s.hits : trouvés par callsign ; s.air : tous ceux des avions concernés.
function add(s, messages, tail) {
  const n = s.raw.length;
  if (!s.ident) s.raw = merge(s.raw, messages);
  else {
    if (tail) s.air = merge(s.air, messages); else s.hits = merge(s.hits, messages);
    s.raw = merge(ofFlight(s.air, s.hits, s.ident), s.hits.map(m => ({ ...m, mine: true })));
  }
  return s.raw.length - n;
}
// Derniers messages d'une immatriculation ou d'un callsign, avec la même règle de rattachement.
async function latest(q) {
  const d = await call({ q, win: 'recent' });
  if (!d.as) return d.messages;
  const tail = d.messages.find(m => m.tail)?.tail;
  return tail ? merge(own(ofFlight((await call({ q: tail, win: 'recent' })).messages, d.messages, d.as)), d.messages) : d.messages;
}

function search(q) {
  q = q.toUpperCase().replace(/\s+/g, '');
  if (!q) return;
  run++;
  S = { q, ident: '', tails: [], air: [], hits: [], scan: Date.now(), todo: null, done: 0, total: 0, holes: 0, raw: [], before: null, type: '', error: '', open: new Set(), fresh: new Set(), known: new Set(), last: Date.now() };
  pill.hidden = true;
  input.value = q;
  input.blur();
  scrollTo(0, 0);
  setUrl(q);
  load();
}

/* ---------- Affichage ---------- */
const el = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids); return e; };
const svg = (d, cls) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS(s.namespaceURI, 'path'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); if (cls) s.setAttribute('class', cls); p.setAttribute('d', d); s.append(p); return s; };
const DAY = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const HOUR = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const PARIS = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' });
const lasts = ms => { const n = Math.max(0, Math.round(ms / 60000)); return n < 1 ? 'moins d’une minute' : n < 60 ? `${n} min` : n < 1440 ? `${Math.floor(n / 60)} h${n % 60 ? ' ' + String(n % 60).padStart(2, '0') : ''}` : `${Math.floor(n / 1440)} j`; };

// Heure d'arrivée d'un résumé : [heure, note, ancienne ?]
function arrival(s) {
  const now = Date.now();
  if (s.down) return [s.down.at, s.down.name === 'Atterrissage' ? 'Atterri' : 'Arrivé au bloc', false];
  if (!s.eta) return null;
  const age = now - s.eta.t, late = now - s.eta.at;
  const got = `reçue il y a ${lasts(age)}`;
  return late > 600000 ? [s.eta.at, `ETA dépassée, ${got}`, true] : age > 1800000 ? [s.eta.at, `ETA ancienne, ${got}`, true] : [s.eta.at, `ETA ${got}`, false];
}

function card(s) {
  flight.hidden = !s;
  if (!s) return;
  const facts = el('dl', ''), a = arrival(s);
  if (s.to) facts.append(el('div', '', el('dt', '', 'Destination'), el('dd', '', s.to)));
  if (a) facts.append(el('div', '', el('dt', '', HOUR.format(a[0]) + ' UTC'), el('dd', '', PARIS.format(a[0]), el('small', '', ' Paris'))));
  flight.replaceChildren(el('div', 'who', el('p', 'big', s.flight || s.tail || S.q), ...(s.flight ? [el('p', 'tail', s.tail)] : [])), facts, ...(a ? [el('p', a[2] ? 'age old' : 'age', a[1])] : []));
}

function bubble(m, main) {
  if (m.ev) {
    const t = el('time', '', m.ev[1] + ' UTC');
    return el('li', 'event' + (S.fresh.has(m.key) ? ' fresh' : '') + (m.mine === false ? ' off' : ''), el('span', '', m.ev[0] + ' ', ...(m.ev[2] ? [m.ev[2] + ' '] : []), t));
  }
  const up = m.dir === 'uplink', li = el('li', (up ? 'msg up' : 'msg') + (m.mine === false ? ' off' : '') + (S.fresh.has(m.key) ? ' fresh' : '')), time = el('time', '', HOUR.format(m.t) + ' UTC');
  const other = m.mine === false ? '' : !main || m.flight !== main.flight || m.tail !== main?.tail ? m.flight || (m.tail !== main?.tail ? m.tail : '') : '';
  const lines = layout(m.text), table = lines.length > 1;
  const body = el('div', table ? 'body table' : 'body', ...lines.map(l => {
    const e = el('div', l.strong ? 'strong' : '', l.text);
    e.style.setProperty('--pad', l.pad);      // la suite d'une ligne trop longue reste sous son début
    return e;
  }));
  li.append(el('p', '', el('b', '', up ? 'Sol' : 'Avion'), time, ...(m.type === 'Autres' ? [] : [el('span', '', m.type)]), ...(other ? [el('span', '', other)] : []), ...(S.fresh.has(m.key) ? [el('span', 'new', 'Nouveau')] : [])), body);
  if (lines.length > 10 || m.text.length > 420) {
    const open = S.open.has(m.key), b = el('button', 'open', open ? 'Réduire' : 'Tout afficher');
    b.type = 'button';
    body.classList.toggle('cut', !open);
    b.onclick = () => { const cut = body.classList.toggle('cut'); b.textContent = cut ? 'Tout afficher' : 'Réduire'; S.open[cut ? 'delete' : 'add'](m.key); };
    li.append(b);
  }
  return li;
}

const MINE = '@';      // filtre « vol recherché »
function render() {
  if (!hero.hidden) { hero.hidden = true; bar.querySelector('.name').hidden = true; $('back').hidden = false; $('back').after(form); $('theme').hidden = true; }
  clear.hidden = false; recent.hidden = followed.hidden = true;
  const built = build(S.raw), { rows } = built, mine = own(rows), main = own(S.raw).length ? mainOf(own(S.raw)) : null, mixed = mine.length < rows.length;
  card(S.sum = summary(S.raw, built));
  star.hidden = !S.raw.length;
  star.setAttribute('aria-pressed', String(!!tracked(S)));

  const counts = new Map();
  for (const m of rows) counts.set(m.type, (counts.get(m.type) || 0) + 1);
  if (!counts.has(S.type) && !(S.type === MINE && mixed)) S.type = '';
  const keep = types.scrollLeft;
  foot.hidden = counts.size < 2 && !mixed;
  types.replaceChildren(...[['', rows.length], ...(mixed ? [[MINE, mine.length]] : []), ...(counts.size < 2 ? [] : [...counts].sort((a, b) => (a[0] === 'Autres') - (b[0] === 'Autres') || b[1] - a[1]))].map(([name, n]) => {
    const b = el('button', '', name === MINE ? S.ident : name || 'Tous', el('span', '', String(n)));
    b.type = 'button';
    b.setAttribute('aria-pressed', String(S.type === name));
    b.onclick = () => { S.type = name; render(); };
    return b;
  }));
  types.scrollLeft = keep;

  const holes = S.holes ? ` ${S.holes * 6} h n’ont pas pu être vérifiées, Airframes répond trop lentement.` : '';
  statusEl.textContent = S.error || (S.busy ? '' : rows.length ? holes.trim()
    : S.raw.length ? 'Aucun message écrit sur 3 jours. Seuls des messages codés ont été captés.' + holes
    : `Aucun message capté pour ${S.q} sur 3 jours.` + holes + (S.field === 'callsign' ? ' Essayer avec l’immatriculation : l’équipage ne saisit pas toujours ce callsign.' : ''));
  if (!S.busy && !S.error && mixed && !mine.length) statusEl.textContent = `Aucun message écrit pour ${S.ident}. Ceux qui suivent concernent d’autres vols du même avion.${holes}`;
  progress();
  // Saisie du type FR1234 : lever le doute avec le numéro de vol du billet.
  if (S.as && !S.error) statusEl.textContent = `Cherché comme callsign ${S.as}. Le numéro de vol du billet n’est pas transmis par l’avion. ${statusEl.textContent}`.trim();

  if (S.busy && !rows.length) list.replaceChildren(el('li', 'ghost'), el('li', 'ghost'), el('li', 'ghost'));
  else {
    let day = '', leg = null;
    const items = [];
    for (const m of rows) {
      if (S.type === MINE ? !m.mine : S.type && m.type !== S.type) continue;
      const d = DAY.format(m.t);
      if (d !== day) { day = d; items.push(el('li', 'day', d[0].toUpperCase() + d.slice(1))); }
      // Changement de vol : dire lequel est recherché et lequel ne l'est pas.
      if (mixed && S.type !== MINE && leg !== m.flight) {
        leg = m.flight;
        items.push(el('li', m.mine ? 'leg mine' : 'leg', el('b', '', m.flight || 'Vol non précisé'), m.mine ? ' vol recherché' : m.flight ? ' autre vol, même avion' : ' même avion'));
      }
      items.push(bubble(m, main));
    }
    list.replaceChildren(...items);
  }

  const [text, go] = S.error ? (S.bad ? [] : ['Réessayer', load])
    : S.busy || S.todo?.length ? ['Plus anciens', load] : [];
  more.hidden = !text || S.busy && !rows.length;
  more.disabled = S.busy;
  more.textContent = S.busy ? 'Chargement des 3 derniers jours' : text || '';
  more.onclick = go || null;
}

/* ---------- Actualisation : toutes les minutes, app ouverte ---------- */
async function poll() {
  const id = run, s = S;
  s.last = Date.now();
  // Par callsign : l'avion connu est interrogé directement (rapide), le callsign seulement toutes les 10 min.
  const tail = s.ident && Date.now() - s.scan < 600000 ? s.raw.find(m => m.tail)?.tail : '';
  if (!tail) s.scan = Date.now();
  let d;
  try { d = await call({ q: tail || s.q, win: 'recent' }); } catch (e) { s.last += (e.wait || 0) * 1000; return; }
  if (id !== run || s.busy) return;
  const more = add(s, d.messages, tail);
  if (s.ident && !tail) for (const t of new Set(d.messages.map(m => m.tail).filter(Boolean))) if (!s.tails.includes(t)) { s.tails.push(t); s.todo.push(['all', null, false, t]); }
  if (s.todo?.length && !s.error) return load();
  if (!more) return card(S.sum);
  const fresh = build(s.raw).rows.filter(m => !s.known.has(m.key));
  if (fresh.length) { s.fresh = new Set(fresh.map(m => m.key)); fresh.forEach(m => s.known.add(m.key)); }
  else if (!s.error) { card(S.sum = summary(s.raw, build(s.raw))); return; }      // rien à ajouter à la liste
  // La lecture en cours ne bouge pas : la hauteur ajoutée en haut est compensée.
  const down = scrollY > 120, h = document.body.scrollHeight;
  render();
  seen();
  if (!down) return;
  scrollBy(0, document.body.scrollHeight - h);
  pill.textContent = fresh.length > 1 ? `${fresh.length} nouveaux messages` : '1 nouveau message';
  pill.hidden = false;
}
pill.addEventListener('click', () => { pill.hidden = true; scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' }); });
addEventListener('scroll', () => { if (!pill.hidden && scrollY < 120) pill.hidden = true; }, { passive: true });

function tick() {
  if (document.hidden || navigator.onLine === false) return;
  if (S) { if (S.busy || S.error) return; if (Date.now() - S.last >= 60000) poll(); else card(S.sum); }
  else if (Date.now() - followAt >= 120000) refreshFollowed();
}
setInterval(tick, 15000);
document.addEventListener('visibilitychange', tick);

/* ---------- Avions suivis (sur l'appareil uniquement) ---------- */
const FOLLOW = 'acars-follow', MAX = 10;
let followAt = 0;
const bare = q => (q || '').replace(/-/g, '');
const tracks = () => { try { return JSON.parse(localStorage.getItem(FOLLOW)) || window.ACARS_FOLLOW || []; } catch { return window.ACARS_FOLLOW || []; } };
const keep = l => { try { localStorage.setItem(FOLLOW, JSON.stringify(l)); } catch {} };
// Une recherche par immatriculation suit l'avion ; par callsign, elle suit le vol.
const nameOf = s => s.field === 'tail' && s.sum?.tail || s.q;
const tracked = s => tracks().find(f => bare(f.q) === bare(nameOf(s)) || bare(f.q) === bare(s.q));
function seen() {
  const l = tracks(), f = S && l.find(x => bare(x.q) === bare(nameOf(S)) || bare(x.q) === bare(S.q));
  if (!f) return;
  f.sum = summary(S.raw, build(S.raw)) || f.sum;
  f.seen = Math.max(f.seen || 0, f.sum?.last?.t || 0);
  keep(l);
}
star.addEventListener('click', () => {
  const on = tracked(S), l = tracks();
  if (on) keep(l.filter(f => f.q !== on.q));
  else if (l.length >= MAX) { statusEl.textContent = `${MAX} avions suivis au maximum. En retirer un pour en ajouter un autre.`; scrollTo(0, 0); return; }
  else { keep([...l, { q: nameOf(S), seen: 0 }]); seen(); }
  star.setAttribute('aria-pressed', String(!on));
});

function showFollowed() {
  const l = tracks();
  followed.hidden = !l.length;
  followed.replaceChildren(el('p', '', 'Suivis'), ...l.map(f => {
    const s = f.sum, a = s && arrival(s), b = el('button', '');
    b.type = 'button';
    const isNew = s?.last && s.last.t > (f.seen || 0);
    const head = el('span', 'row', el('b', '', f.q), el('span', 'sub', s ? [s.flight && bare(s.flight) !== bare(f.q) ? s.flight : s.tail !== f.q ? s.tail : '', s.to && 'vers ' + s.to].filter(Boolean).join(' ') : f.done ? 'Rien de capté récemment' : 'Recherche'));
    if (a) head.append(el('span', a[2] ? 'eta old' : 'eta', PARIS.format(a[0])));
    b.append(head);
    if (s?.last) b.append(el('span', isNew ? 'last new' : 'last', `${s.last.who ? s.last.who + ', ' : ''}${s.last.text}`));
    if (a) b.append(el('span', 'note', `${HOUR.format(a[0])} UTC. ${a[1]}`));
    b.onclick = () => search(f.q);
    return b;
  }));
}
async function refreshFollowed() {
  const id = run;
  followAt = Date.now();
  for (const { q } of tracks()) {
    let sum;
    try { const raw = await latest(q); sum = summary(raw, build(raw)); } catch (e) { if (e.message === 'quota') return; continue; }
    const l = tracks(), f = l.find(x => x.q === q);
    if (f) { f.sum = sum || f.sum; f.done = true; keep(l); }
    if (id !== run) return;
    showFollowed();
  }
}

/* ---------- Accueil et recherches récentes (sur l'appareil uniquement) ---------- */
const KEY = 'acars-recent';
const saved = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } };
function remember(q) { try { localStorage.setItem(KEY, JSON.stringify([q, ...saved().filter(x => x !== q)].slice(0, 5))); } catch {} }
function home() {
  run++; S = null;
  star.hidden = pill.hidden = true; $('theme').hidden = false;
  hero.hidden = false; bar.querySelector('.name').hidden = false; $('back').hidden = true; hero.append(form);
  input.value = '';
  clear.hidden = flight.hidden = foot.hidden = more.hidden = true;
  statusEl.textContent = ''; list.replaceChildren();
  setUrl('');
  const has = new Set(tracks().map(f => bare(f.q)));
  const r = (window.ACARS_RECENT || saved()).filter(q => !has.has(bare(q)));
  showFollowed();
  if (Date.now() - followAt >= 30000) refreshFollowed();
  recent.hidden = !r.length;
  recent.replaceChildren(el('p', '', 'Récents'), ...r.map(q => { const b = el('button', '', q, svg('m9 6 6 6-6 6')); b.type = 'button'; b.onclick = () => search(q); return b; }));
}
form.addEventListener('submit', e => { e.preventDefault(); search(input.value); });
input.addEventListener('focus', () => input.select());
clear.addEventListener('click', () => { input.value = ''; input.focus(); });
$('back').addEventListener('click', () => { input.blur(); home(); scrollTo(0, 0); });

/* ---------- Thème : celui du téléphone par défaut, le bouton l'inverse ---------- */
const system = matchMedia('(prefers-color-scheme:dark)');
const dark = () => root.dataset.theme ? root.dataset.theme === 'dark' : system.matches;
const metas = [...document.querySelectorAll('meta[name=theme-color]')], auto = metas.map(m => m.content);
const tint = () => metas.forEach((m, i) => { m.content = root.dataset.theme ? (dark() ? '#0a1124' : '#082B50') : auto[i]; });
$('theme').addEventListener('click', () => {
  const next = dark() ? 'light' : 'dark', same = (next === 'dark') === system.matches;
  if (same) delete root.dataset.theme; else root.dataset.theme = next;
  try { if (same) localStorage.removeItem('acars-theme'); else localStorage.setItem('acars-theme', next); } catch {}
  tint();
});
tint();

window.ACARS_TEST = { ofFlight, join, summary, arrival, moment, layout, build, readable, clean, event, etaOf };
/* ---------- Mise à jour automatique ----------
   À l'ouverture, au retour dans l'app et toutes les 10 min : si le site a changé, l'app se recharge
   et reprend la recherche en cours. Jamais pendant une saisie ou un chargement. */
const FILES = ['/app.js', '/styles.css'], RESUME = 'acars-resume', LAST = 'acars-reload';
let checked = 0, stale = false;
function reload() {
  stale = true;
  if (document.activeElement === input || S?.busy) return;               // repris à la prochaine vérification
  try {
    if (Date.now() - (Number(sessionStorage.getItem(LAST)) || 0) < 60000) return;   // pas de boucle
    sessionStorage.setItem(LAST, Date.now());
    if (S) sessionStorage.setItem(RESUME, S.q);
  } catch { return; }
  location.reload();
}
async function check() {
  if (document.hidden || navigator.onLine === false) return;
  if (stale) return reload();
  if (Date.now() - checked < 60000) return;
  checked = Date.now();
  try {
    for (const f of FILES) {
      const mine = await caches.match(f), r = await fetch(f + '?check', { cache: 'no-store' });
      if (mine && r.ok && await mine.text() !== await r.text()) return reload();
    }
  } catch {}
}
let resume = null;
try { resume = sessionStorage.getItem(RESUME); sessionStorage.removeItem(RESUME); } catch {}

const first = window.ACARS_FIRST || resume || new URLSearchParams(location.search).get('q');
if (first) search(first); else home();
if ('serviceWorker' in navigator && !window.ACARS_API) {
  const had = navigator.serviceWorker.controller;
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {});
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had) reload(); });
  document.addEventListener('visibilitychange', check);
  addEventListener('pageshow', check);
  input.addEventListener('blur', () => { if (stale) setTimeout(check, 500); });
  setInterval(check, 600000);
}
}
