'use strict';
{
const $ = id => document.getElementById(id);
const form = $('form'), input = $('q'), clear = $('clear'), types = $('types'), statusEl = $('status'), recent = $('recent'), flight = $('flight'), list = $('list'), more = $('more');
const foot = $('foot'), hero = $('hero'), bar = $('bar'), root = document.documentElement;

// Appli installée sur iPhone : ne jamais toucher à l'adresse. Avec iOS 26, chaque changement
// (pushState / replaceState) fait revenir le dégradé flou sous la barre d'état.
const setUrl = q => { if (window.ACARS_API || navigator.standalone === true) return; history.replaceState(null, '', q ? '?q=' + encodeURIComponent(q) : location.pathname); };

/* ---------- Lecture des messages ---------- */

// Retire les en-têtes techniques, sans toucher au contenu.
function clean(text) {
  let t = text.replace(/\r\n?/g, '\n').replace(/[^\S\n]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  if (/^\/[A-Z0-9]{7}\.TI2\//.test(t)) t = t.replace(/^\/[A-Z0-9]{7}\.TI2\//, '').replace(/[0-9A-F]{4}$/, '');
  t = t.replace(/^QU[A-Z0-9]+~1\S*\s+/, '');               // adresse réseau en première ligne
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
  if (Q[label] && (m = new RegExp(`^[A-Z]{4}[A-Z]{4}${CLOCK}`).exec(t))) return [EVENTS[Q[label]], `${m[1]}:${m[2]}`];
  if ((m = /^-*(OUT|OFF|ON|IN)N? ?(?:REPORT|RPT)\b/.exec(t))) {
    const h = new RegExp(`\\b${m[1]} ${CLOCK}`).exec(t.slice(m[0].length));
    if (h) return [EVENTS[m[1]], `${h[1]}:${h[2]}`];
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

// Un même message est capté par plusieurs stations : il n'apparaît qu'une fois.
function build(raw) {
  const rows = [], seen = new Map();
  let eta = null;
  for (const m of raw) {
    const t = Date.parse(m.at), label = (m.label || '').toUpperCase(), text = clean(m.text || '');
    const e = etaOf(label, text);
    if (e) { if (!eta || t > eta.t) eta = { t, value: e, flight: m.flight }; continue; }
    const ev = event(label, text);
    if (!ev && !readable(text)) continue;
    const key = ev ? [m.tail, m.flight, ...ev].join('|') : [m.tail, text.replace(/\s+/g, ' ')].join('|');
    const twin = (seen.get(key) || []).find(x => Math.abs(x.t - t) < 180000);
    if (twin) { twin.t = Math.min(twin.t, t); continue; }
    // Même message reçu coupé par une station : garder la version la plus longue.
    const flat = text.replace(/\s+/g, ' ');
    const part = !ev && flat.length >= 20 && rows.find(x => !x.ev && x.tail === m.tail && x.dir === m.dir && Math.abs(x.t - t) < 180000 && (x.flat.startsWith(flat) || flat.startsWith(x.flat)));
    if (part && part.flat.length >= flat.length) { part.t = Math.min(part.t, t); continue; }
    if (part) rows.splice(rows.indexOf(part), 1);
    const up = text.toUpperCase();
    const row = { ...m, t, text, flat, ev, type: ev ? 'Mouvements' : (TYPES.find(([, f]) => f(label, up)) || ['Autres'])[0] };
    seen.set(key, [...(seen.get(key) || []), row]);
    rows.push(row);
  }
  return { rows: rows.sort((a, b) => b.t - a.t), eta };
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

async function load(reset) {
  const id = run, s = S;
  s.busy = true; s.error = '';
  render();
  try {
    let raw = reset ? [] : s.raw, before = reset ? null : s.before;
    // Beaucoup de messages sont codés : continuer un peu tant que peu de texte est trouvé.
    const had = build(raw).rows.length;
    for (let page = 0; page < 4; page++) {
      const d = await call({ q: s.q, step: s.step, ...(before ? { before } : {}) });
      if (id !== run) return;
      raw = raw.concat(d.messages); before = d.next;
      Object.assign(s, { raw, before, hours: d.hours, wider: d.wider });
      const found = build(raw).rows.length - had;
      if (found >= 6) break;
      if (!before) {
        if (found || had || !d.wider) break;
        s.step = 1; raw = [];                       // rien de lisible : élargir la période une fois
      }
    }
    if (s.raw.length) remember(s.q);
  } catch (e) {
    if (id !== run) return;
    s.bad = e.message === 'format';
    s.error = navigator.onLine === false ? 'Hors ligne. La recherche demande une connexion.' : (ERRORS[e.message] || ERRORS.indisponible) + (e.wait ? ` Réessayer dans ${e.wait} s.` : '');
  }
  s.busy = false;
  render();
}

function search(q) {
  q = q.toUpperCase().replace(/\s+/g, '');
  if (!q) return;
  run++;
  S = { q, step: 0, raw: [], before: null, type: '', error: '' };
  input.value = q;
  input.blur();
  scrollTo(0, 0);
  setUrl(q);
  load(true);
}

/* ---------- Affichage ---------- */
const el = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids); return e; };
const svg = (d, cls) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS(s.namespaceURI, 'path'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); if (cls) s.setAttribute('class', cls); p.setAttribute('d', d); s.append(p); return s; };
const DAY = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const HOUR = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const period = h => h <= 24 ? `${h} h` : `${h / 24} jours`;

function card(eta) {
  const m = S.raw[0];
  flight.hidden = !m;
  if (!m) return;
  const same = S.raw.filter(r => r.flight === m.flight), to = same.find(r => r.to)?.to;
  const facts = el('dl', '');
  if (to) facts.append(el('div', '', el('dt', '', 'Destination'), el('dd', '', to)));
  if (eta && eta.flight === m.flight) facts.append(el('div', '', el('dt', '', 'ETA UTC'), el('dd', '', eta.value)));
  flight.replaceChildren(el('div', 'who', el('p', 'big', m.flight || m.tail || S.q), ...(m.flight ? [el('p', 'tail', m.tail)] : [])), facts);
}

function bubble(m, main) {
  if (m.ev) {
    const t = el('time', '', m.ev[1] + ' UTC');
    return el('li', 'event', el('span', '', m.ev[0] + ' ', t));
  }
  const up = m.dir === 'uplink', li = el('li', up ? 'msg up' : 'msg'), time = el('time', '', HOUR.format(m.t) + ' UTC');
  const other = m.flight !== main.flight || m.tail !== main.tail ? m.flight || (m.tail !== main.tail ? m.tail : '') : '';
  const lines = layout(m.text), table = lines.length > 1;
  const body = el('div', table ? 'body table' : 'body', ...lines.map(l => {
    const e = el('div', l.strong ? 'strong' : '', l.text);
    e.style.setProperty('--pad', l.pad);      // la suite d'une ligne trop longue reste sous son début
    return e;
  }));
  li.append(el('p', '', el('b', '', up ? 'Sol' : 'Avion'), time, ...(m.type === 'Autres' ? [] : [el('span', '', m.type)]), ...(other ? [el('span', '', other)] : [])), body);
  if (lines.length > 10 || m.text.length > 420) {
    const b = el('button', 'open', 'Tout afficher');
    b.type = 'button';
    body.classList.add('cut');
    b.onclick = () => { b.textContent = body.classList.toggle('cut') ? 'Tout afficher' : 'Réduire'; };
    li.append(b);
  }
  return li;
}

function render() {
  if (!hero.hidden) { hero.hidden = true; bar.querySelector('.name').hidden = true; $('back').hidden = false; $('back').after(form); }
  clear.hidden = false; recent.hidden = true;
  const { rows, eta } = build(S.raw);
  card(eta);

  const counts = new Map();
  for (const m of rows) counts.set(m.type, (counts.get(m.type) || 0) + 1);
  if (!counts.has(S.type)) S.type = '';
  const keep = types.scrollLeft;
  foot.hidden = counts.size < 2;
  types.replaceChildren(...[['', rows.length], ...[...counts].sort((a, b) => (a[0] === 'Autres') - (b[0] === 'Autres') || b[1] - a[1])].map(([name, n]) => {
    const b = el('button', '', name || 'Tous', el('span', '', String(n)));
    b.type = 'button';
    b.setAttribute('aria-pressed', String(S.type === name));
    b.onclick = () => { S.type = name; render(); };
    return b;
  }));
  types.scrollLeft = keep;

  statusEl.textContent = S.error || (S.busy || rows.length || !S.hours ? ''
    : S.raw.length ? `Aucun message écrit sur ${period(S.hours)}. Seuls des messages codés ont été captés.`
    : `Aucun message capté pour ${S.q} sur ${period(S.hours)}.`);

  if (S.busy && !rows.length) list.replaceChildren(el('li', 'ghost'), el('li', 'ghost'), el('li', 'ghost'));
  else {
    let day = '';
    const items = [];
    for (const m of rows) {
      if (S.type && m.type !== S.type) continue;
      const d = DAY.format(m.t);
      if (d !== day) { day = d; items.push(el('li', 'day', d[0].toUpperCase() + d.slice(1))); }
      items.push(bubble(m, S.raw[0]));
    }
    list.replaceChildren(...items);
  }

  const [text, go] = S.error ? (S.bad ? [] : ['Réessayer', () => load(!S.raw.length)])
    : S.before ? ['Plus anciens', () => load(false)]
    : S.wider ? ['Chercher sur ' + period(S.wider), () => { S.step = 1; load(true); }] : [];
  more.hidden = !text || S.busy && !rows.length;
  more.disabled = S.busy;
  more.textContent = S.busy ? 'Recherche' : text || '';
  more.onclick = go || null;
}

/* ---------- Accueil et recherches récentes (sur l'appareil uniquement) ---------- */
const KEY = 'acars-recent';
const saved = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } };
function remember(q) { try { localStorage.setItem(KEY, JSON.stringify([q, ...saved().filter(x => x !== q)].slice(0, 5))); } catch {} }
function home() {
  run++; S = null;
  hero.hidden = false; bar.querySelector('.name').hidden = false; $('back').hidden = true; hero.append(form);
  input.value = '';
  clear.hidden = flight.hidden = foot.hidden = more.hidden = true;
  statusEl.textContent = ''; list.replaceChildren();
  setUrl('');
  const r = window.ACARS_RECENT || saved();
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

window.ACARS_TEST = { layout, build, readable, clean, event, etaOf };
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
