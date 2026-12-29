'use strict';
{
const { layout, join, mainOf, moment, build, summary, merge, ofFlight, own, readable, clean, event, etaOf, weather } = window.ACARS;
// Recherche par aéroport : seule la météo de ce terrain est gardée.
const view = raw => { const r = build(raw); return S?.fleet?.wx ? { ...r, rows: weather(r.rows, S.fleet.code) } : r; };
const $ = id => document.getElementById(id);
const form = $('form'), input = $('q'), clear = $('clear'), types = $('types'), statusEl = $('status'), recent = $('recent'), flight = $('flight'), list = $('list'), more = $('more');
const foot = $('foot'), hero = $('hero'), bar = $('bar'), root = document.documentElement;
const followed = $('followed'), star = $('follow'), pill = $('pill');

// Appli installée sur iPhone : ne jamais toucher à l'adresse. Avec iOS 26, chaque changement
// (pushState / replaceState) fait revenir le dégradé flou sous la barre d'état.
const setUrl = q => { if (window.ACARS_API || navigator.standalone === true) return; history.replaceState(null, '', q ? '?q=' + encodeURIComponent(q) : location.pathname); };

/* ---------- Données ---------- */
const call = window.ACARS_API || (async params => {
  const r = await fetch('/api/messages?' + new URLSearchParams(params));
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(body.error || 'indisponible'), { wait: body.wait });
  return body;
});
const ERRORS = {
  format: 'Format non reconnu. Exemples : F-HBAB, RYR6AE, AFR pour une compagnie, LFPG pour la météo d’un aéroport.',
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
  let left = S.fleet ? 10 : PAGES, failed = null, goal = view(s.raw).rows.length + 30;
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
    if (d.field === 'airport') { if (!s.fleet) left = 9; s.fleet = { code: d.code, name: d.name, wx: true }; }
    if (d.field === 'airline') { if (!s.fleet) left = 9; s.fleet = { code: d.code, name: d.name }; }
    if (!tail) { s.field = d.field; s.ident = d.as || ''; s.as = d.number ? d.as : ''; }
    if (d.next) s.todo.unshift([win, d.next, false, tail]); else if (!tail) s.done++;
    const more = add(s, d.messages, tail);
    if (!tail && s.ident) for (const t of new Set(d.messages.map(m => m.tail).filter(Boolean))) {
      if (!s.tails.includes(t)) { s.tails.push(t); s.todo.unshift(['all', null, false, t]); }
    }
    if (more) {
      s.known = new Set(view(s.raw).rows.map(m => m.key));
      remember(s.q);
      render();
      seen();
      if (s.fleet && s.known.size >= goal) left = 0;      // compagnie : assez de messages, la suite à la demande
    } else progress();
  };
  if (!s.todo) await step([]);
  const lane = async () => { while (id === run && !failed && s.todo?.length && left > 0) await step(s.todo.shift()); };
  await Promise.all(s.fleet ? [lane()] : [lane(), lane(), lane()]);      // compagnie : du plus récent au plus ancien, sans trou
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
  if (S.busy && !S.error && !view(S.raw).rows.length) statusEl.textContent = S.fleet ? `Recherche des messages ${S.fleet.code}` : S.total > 1 ? `Recherche de ${S.q} : ${S.done * 72 / S.total} h sur 72` : '';
}
// Le même callsign peut voler sur un autre avion d'un jour à l'autre : pour ces avions-là, seuls les messages du vol
// recherché sont gardés. Les autres vols affichés sont ceux de l'avion le plus récent (s.plane).
// Ajoute des messages reçus. s.hits : trouvés par callsign ; s.air : tous ceux des avions concernés.
function add(s, messages, tail) {
  const old = s.raw;
  if (!s.ident) s.raw = merge(s.raw, messages);
  else {
    if (tail) s.air = merge(s.air, messages); else s.hits = merge(s.hits, messages);
    s.plane = s.hits.find(m => m.tail)?.tail || '';
    s.raw = merge(ofFlight(s.air, s.hits, s.ident), s.hits.map(m => ({ ...m, mine: true }))).filter(m => m.mine || m.tail === s.plane);
  }
  const ids = new Set(old.map(m => m.id));
  return s.raw.length !== old.length || s.raw.some(m => !ids.has(m.id));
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
  S = { q, ident: '', tails: [], air: [], hits: [], scan: Date.now(), todo: null, done: 0, total: 0, holes: 0, raw: [], before: null, type: '', only: false, mixed: null, error: '', open: new Set(), fresh: new Set(), known: new Set(), last: Date.now() };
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
const HOUR = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const DATE = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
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
  if (S.fleet) {
    const n = new Set(view(S.raw).rows.map(m => m.tail)).size;
    flight.hidden = !n;
    flight.replaceChildren(el('div', 'who', el('p', 'big', S.fleet.code), ...(S.fleet.name ? [el('p', 'tail', S.fleet.name)] : [])), el('dl', '', el('div', '', el('dt', '', S.fleet.wx ? 'Messages' : n > 1 ? 'Avions' : 'Avion'), el('dd', '', String(S.fleet.wx ? view(S.raw).rows.length : n)))), ...pick());
    return;
  }
  flight.hidden = !s;
  if (!s) return;
  const facts = el('dl', ''), a = arrival(s);
  if (s.to) facts.append(el('div', '', el('dt', '', 'Destination'), el('dd', '', s.to)));
  if (a) facts.append(el('div', '', el('dt', '', HOUR.format(a[0]) + ' UTC'), el('dd', '', PARIS.format(a[0]), el('small', '', ' Paris'))));
  flight.replaceChildren(el('div', 'who', el('p', 'big', s.flight || s.tail || S.q), ...(s.flight ? [el('p', 'tail', s.tail)] : [])), facts, ...(a ? [el('p', a[2] ? 'age old' : 'age', a[1])] : []), ...(S.mixed ? [scope()] : []), ...pick());
}
// Une fois l'étoile mise, le choix des notifications est aussi dans la carte.
const pick = () => { const f = tracked(S); return f && pushState() === 'on' ? [choice(f.q, () => card(S.sum))] : []; };
// « Ce vol / Cette immat » : seulement si l'avion a aussi des messages hors du vol recherché.
function scope() {
  const box = el('div', 'scope');
  box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Messages affichés');
  for (const [only, name, n] of [[true, 'Ce vol', S.mixed[0]], [false, 'Cette immat', S.mixed[1]]]) {
    const b = el('button', '', name, el('span', '', String(n)));
    b.type = 'button'; b.setAttribute('aria-pressed', String(S.only === only));
    b.onclick = () => { if (S.only !== only) { S.only = only; render(); } };
    box.append(b);
  }
  return box;
}

function bubble(m, main) {
  // Compagnie : chaque message dit son vol et son avion ; toucher ouvre l'avion.
  const go = S.fleet ? el('button', 'plane', [m.flight, m.tail].filter(Boolean).join(', ')) : null;
  if (go) { go.type = 'button'; go.onclick = () => search(m.tail || m.flight); }
  if (m.ev) {
    const t = el('time', '', `${DATE.format(m.at2)} · ${m.ev[1]} UTC`);
    return el('li', 'event' + (S.fresh.has(m.key) ? ' fresh' : '') + (m.mine === false ? ' off' : ''), el('span', '', m.ev[0] + ' ', ...(m.ev[2] ? [m.ev[2] + ' '] : []), t), ...(go ? [go] : []));
  }
  const up = m.dir === 'uplink', li = el('li', (up ? 'msg up' : 'msg') + (m.mine === false ? ' off' : '') + (S.fresh.has(m.key) ? ' fresh' : '')), time = el('time', '', `${DATE.format(m.t)} · ${HOUR.format(m.t)} UTC`);
  const other = S.ident || S.fleet ? '' : !main || m.flight !== main.flight || m.tail !== main?.tail ? m.flight || (m.tail !== main?.tail ? m.tail : '') : '';
  const lines = layout(m.text), table = lines.length > 1;
  const body = el('div', table ? 'body table' : 'body', ...lines.map(l => {
    const e = el('div', l.strong ? 'strong' : l.text ? '' : 'gap', l.text);
    e.style.setProperty('--pad', l.pad);      // la suite d'une ligne trop longue reste sous son début
    return e;
  }));
  li.append(el('p', '', el('b', '', up ? 'Sol' : 'Avion'), time, ...(m.type === 'Autres' ? [] : [el('span', '', m.type)]), ...(other ? [el('span', '', other)] : []), ...(S.fresh.has(m.key) ? [el('span', 'new', 'Nouveau')] : [])), ...(go ? [go] : []), body);
  if (lines.length > 10 || m.text.length > 420) {
    const open = S.open.has(m.key), b = el('button', 'open', open ? 'Réduire' : 'Tout afficher');
    b.type = 'button';
    body.classList.toggle('cut', !open);
    b.onclick = () => { const cut = body.classList.toggle('cut'); b.textContent = cut ? 'Tout afficher' : 'Réduire'; S.open[cut ? 'delete' : 'add'](m.key); };
    li.append(b);
  }
  return li;
}

function render() {
  if (!hero.hidden) { hero.hidden = true; bar.querySelector('.name').hidden = true; $('back').hidden = false; $('back').after(form); $('theme').hidden = true; }
  clear.hidden = false; recent.hidden = followed.hidden = true;
  const built = view(S.raw), every = built.rows, mine = own(every), main = own(S.raw).length ? mainOf(own(S.raw)) : null, mixed = mine.length < every.length,
    only = S.only && mine.length > 0,
    immat = every.filter(m => m.tail === S.plane),                // « Cette immat » : l'avion le plus récent du vol, et lui seul
    rows = !mixed ? every : only ? mine : immat,
    planes = new Set(rows.map(m => m.tail)).size > 1;      // vol assuré par plusieurs avions sur la période
  S.mixed = mixed && mine.length ? [mine.length, immat.length] : null;
  card(S.sum = S.fleet ? null : summary(S.raw, built));
  star.hidden = !S.raw.length;
  star.setAttribute('aria-pressed', String(!!tracked(S)));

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

  const holes = S.holes ? ` ${S.holes * 6} h n’ont pas pu être vérifiées, Airframes répond trop lentement.` : '';
  statusEl.textContent = S.error || (S.busy ? '' : rows.length ? holes.trim()
    : S.raw.length ? 'Aucun message écrit sur 3 jours. Seuls des messages codés ont été captés.' + holes
    : `Aucun message capté pour ${S.q} sur 3 jours.` + holes + (S.field === 'callsign' ? ' Essayer avec l’immatriculation : l’équipage ne saisit pas toujours ce callsign.' : ''));
  if (!S.busy && !S.error && mixed && !mine.length) statusEl.textContent = `Aucun message écrit pour ${S.ident}. Ceux qui suivent concernent d’autres vols du même avion.${holes}`;
  if (S.fleet && !S.busy && !S.error && !rows.length) statusEl.textContent = S.todo?.length ? `${S.fleet.wx ? 'Pas encore de météo' : 'Que des messages codés'} pour ${S.fleet.code} jusqu’ici. Remonter plus loin avec « Plus anciens ».` : S.fleet.wx ? `Aucune météo de ${S.fleet.code} captée sur 24 h. Le terrain n’a peut-être pas de D-ATIS, ou aucune station ne l’entend.` : `Aucun message écrit capté pour ${S.fleet.code} sur 24 h.`;
  progress();
  // Saisie du type FR1234 : lever le doute avec le numéro de vol du billet.
  if (S.as && !S.error) statusEl.textContent = `Cherché comme callsign ${S.as}. Le numéro de vol du billet n’est pas transmis par l’avion. ${statusEl.textContent}`.trim();

  if (S.busy && !rows.length) list.replaceChildren(el('li', 'ghost'), el('li', 'ghost'), el('li', 'ghost'));
  else {
    // Le premier titre est inutile quand la carte dit déjà le vol et l'avion.
    let leg = S.sum ? `${S.ident}|${S.plane}` : null;
    const items = [];
    for (const m of rows) {
      if (S.type && m.type !== S.type) continue;
      // Changement de vol : dire lequel est recherché et lequel ne l'est pas.
      const part = m.flight + '|' + m.tail;
      if (S.ident && (mixed && !only || planes) && leg !== part) {
        leg = part;
        items.push(el('li', m.mine ? 'leg mine' : 'leg', el('b', '', m.flight || 'Vol non précisé'), m.mine ? ' vol recherché' + (planes ? ', ' + m.tail : '') : m.flight ? ' autre vol, même avion' : ' même avion'));
      }
      items.push(bubble(m, main));
    }
    list.replaceChildren(...items);
  }

  const [text, go] = S.error ? (S.bad ? [] : ['Réessayer', load])
    : S.busy || S.todo?.length ? ['Plus anciens', load] : [];
  more.hidden = !text || S.busy && !rows.length;
  more.disabled = S.busy;
  more.textContent = S.busy ? S.fleet ? 'Chargement' : 'Chargement des 3 derniers jours' : text || '';
  more.onclick = go || null;
}

/* ---------- Actualisation : toutes les minutes, app ouverte ---------- */
async function poll() {
  polling = true;
  try { await pollNow(); } finally { polling = false; }
}
async function pollNow() {
  const id = run, s = S;
  s.last = Date.now();
  // Par callsign : l'avion connu est interrogé directement (rapide), le callsign seulement toutes les 10 min.
  const tail = s.ident && Date.now() - s.scan < 600000 ? s.plane : '';
  if (!tail) s.scan = Date.now();
  let d;
  try { d = await call({ q: tail || s.q, win: 'recent' }); } catch (e) { s.last += (e.wait || 0) * 1000; return; }
  if (id !== run || s.busy) return;
  const more = add(s, d.messages, tail);
  if (s.ident && !tail) for (const t of new Set(d.messages.map(m => m.tail).filter(Boolean))) if (!s.tails.includes(t)) { s.tails.push(t); s.todo.push(['all', null, false, t]); }
  if (s.todo?.length && !s.error) return load();
  if (!more) return card(S.sum);
  const fresh = view(s.raw).rows.filter(m => !s.known.has(m.key));
  if (fresh.length) { s.fresh = new Set(fresh.map(m => m.key)); fresh.forEach(m => s.known.add(m.key)); }
  else if (!s.error) { card(S.sum = s.fleet ? null : summary(s.raw, build(s.raw))); return; }      // rien à ajouter à la liste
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
// Barre sous l'en-tête : se remplit jusqu'à la prochaine actualisation, reste pleine pendant la requête.
const gauge = $('refresh');
let gaugeAt = 0, polling = false;
function fill() {
  const every = S ? 60000 : 120000, at = S ? S.last : followAt;
  gauge.hidden = navigator.onLine === false || (S ? S.busy || !!S.error : !planes().length);
  const p = polling ? 1 : Math.min(1, Math.max(0, (Date.now() - at) / every));
  gauge.style.transition = p < gaugeAt ? 'none' : '';            // repart de zéro sans glisser en arrière
  gauge.style.transform = `scaleX(${gaugeAt = p})`;
}
let beats = 0;
setInterval(() => {
  if (document.hidden) return;
  const due = S ? Date.now() - S.last >= 60000 : Date.now() - followAt >= 120000;
  if (due || ++beats % 15 === 0) tick();
  fill();
}, 1000);
document.addEventListener('visibilitychange', () => { tick(); fill(); });

/* ---------- Avions suivis (sur l'appareil uniquement) ---------- */
const FOLLOW = 'acars-follow', MAX = 10;
let followAt = 0;
const bare = q => (q || '').replace(/-/g, '');
const tracks = () => { try { return JSON.parse(localStorage.getItem(FOLLOW)) || window.ACARS_FOLLOW || []; } catch { return window.ACARS_FOLLOW || []; } };
const keep = l => { try { localStorage.setItem(FOLLOW, JSON.stringify(l)); } catch {} };
// Une recherche par immatriculation suit l'avion ; par callsign, elle suit le vol.
// Une compagnie suivie est notifiée, mais n'a pas de résumé sur l'accueil (requête trop lourde).
const planes = () => tracks().filter(f => f.fleet === undefined);
const nameOf = s => s.fleet ? s.fleet.code : s.field === 'tail' && s.sum?.tail || s.q;
const tracked = s => tracks().find(f => bare(f.q) === bare(nameOf(s)) || bare(f.q) === bare(s.q));
function seen() {
  const l = tracks(), f = S && !S.fleet && l.find(x => bare(x.q) === bare(nameOf(S)) || bare(x.q) === bare(S.q));
  if (!f) return;
  f.sum = summary(S.raw, build(S.raw)) || f.sum;
  f.seen = Math.max(f.seen || 0, f.sum?.last?.t || 0);
  keep(l);
}
star.addEventListener('click', () => {
  const on = tracked(S), l = tracks();
  if (on) keep(l.filter(f => f.q !== on.q));
  else if (l.length >= MAX) { statusEl.textContent = `${MAX} favoris au maximum. En retirer un pour en ajouter un autre.`; scrollTo(0, 0); return; }
  else { keep([...l, { q: nameOf(S), seen: 0, ...(S.fleet ? { fleet: S.fleet.name } : {}) }]); seen(); }
  star.setAttribute('aria-pressed', String(!on));
  card(S.sum);
  // Premier suivi : c'est le bon moment pour demander l'autorisation. Jamais redemandé après un refus ou un arrêt.
  if (!on && pushState() === 'ask' && !pushOff()) enablePush(); else syncPush();
});

function showFollowed() {
  const l = tracks();
  followed.hidden = !l.length;
  followed.replaceChildren(el('p', '', 'Suivis'), ...l.map(f => {
    const s = f.sum, a = s && arrival(s), b = el('button', '');
    b.type = 'button';
    const isNew = s?.last && s.last.t > (f.seen || 0);
    const head = el('span', 'row', el('b', '', f.q), el('span', 'sub', f.fleet !== undefined ? f.fleet || 'Compagnie' : s ? [s.flight && bare(s.flight) !== bare(f.q) ? s.flight : s.tail !== f.q ? s.tail : '', s.to && 'vers ' + s.to].filter(Boolean).join(' ') : f.done ? 'Rien de capté récemment' : 'Recherche'));
    if (a) head.append(el('span', a[2] ? 'eta old' : 'eta', PARIS.format(a[0])));
    b.append(head);
    if (s?.last) b.append(el('span', isNew ? 'last new' : 'last', `${s.last.who ? s.last.who + ', ' : ''}${s.last.text}`));
    if (a) b.append(el('span', 'note', `${HOUR.format(a[0])} UTC. ${a[1]}`));
    b.onclick = () => search(f.q);
    return el('div', 'item', b, ...(pushState() === 'on' ? [choice(f.q, showFollowed)] : []));
  }), ...(l.length ? [bell()] : []));
}

/* ---------- Notifications des avions suivis ----------
   Le serveur surveille Airframes et prévient le téléphone, même app fermée. Il ne connaît que la liste suivie. */
const PUSH = 'acars-push';          // 'on' ou 'off' : choix fait sur cet appareil
let pushNote = '', pushBusy = false;
const pushSet = v => { try { localStorage.setItem(PUSH, v); } catch {} };
const pushGet = () => { try { return localStorage.getItem(PUSH); } catch { return null; } };
const pushOff = () => pushGet() === 'off';
const iphone = /iPhone|iPad|iPod/.test(navigator.userAgent) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
// 'install' : iPhone hors écran d'accueil ; 'none' : navigateur sans notifications ; 'denied' ; 'on' ; 'ask'
function pushState() {
  if (window.ACARS_PUSH) return window.ACARS_PUSH;
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return iphone && !navigator.standalone ? 'install' : 'none';
  if (Notification.permission === 'denied') return 'denied';
  return Notification.permission === 'granted' && pushGet() === 'on' ? 'on' : 'ask';
}
const post = async body => {
  const r = await fetch('/api/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error('push');
  return r.json();
};
async function subscription(create) {
  const reg = await navigator.serviceWorker.ready, old = await reg.pushManager.getSubscription();
  if (old || !create) return old;
  const { key } = await (await fetch('/api/push')).json();
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)) });
}
async function enablePush() {
  if (pushBusy) return;
  pushBusy = true; pushNote = '';
  try {
    // iPhone : l'autorisation doit être demandée directement au toucher, avant toute requête.
    if (await Notification.requestPermission() === 'granted') {
      const sub = await subscription(true), d = await post({ sub, follows: wishes(), hello: true });
      pushSet('on');
      if (!d.ready) pushNote = 'Le serveur de surveillance n’est pas encore en service.';
    }
  } catch { pushNote = 'Activation impossible pour le moment. Réessayer.'; }
  pushBusy = false;
  if (S) card(S.sum); else showFollowed();
}
async function disablePush() {
  pushSet('off'); pushNote = '';
  showFollowed();
  try { const sub = await subscription(false); if (sub) { await post({ sub, follows: [] }); await sub.unsubscribe(); } } catch {}
}
// Envoie la liste suivie au serveur, à chaque changement et à chaque ouverture.
async function syncPush() {
  if (window.ACARS_PUSH || pushState() !== 'on') return;
  try { const d = await post({ sub: await subscription(true), follows: wishes() }); pushNote = d.ready ? '' : 'Le serveur de surveillance ne répond plus.'; if (!S && pushNote) showFollowed(); } catch {}
}
const wishes = () => tracks().map(f => f.free ? { q: f.q, free: true } : f.q);
// Choix propre à chaque suivi : tous les messages, ou seulement ceux écrits par quelqu'un.
function choice(q, done) {
  const now = !!tracks().find(f => f.q === q)?.free, box = el('div', 'choice');
  box.setAttribute('role', 'group'); box.setAttribute('aria-label', `Notifications ${q}`);
  box.append(el('span', '', 'Notifications'));
  for (const [free, name] of [[false, 'Tous'], [true, 'Free text']]) {
    const b = el('button', '', name);
    b.type = 'button'; b.setAttribute('aria-pressed', String(now === free));
    b.onclick = () => {
      if (now === free) return;
      const l = tracks(), f = l.find(x => x.q === q);
      if (!f) return;
      f.free = free; keep(l); syncPush(); done();
    };
    box.append(b);
  }
  return box;
}
function bell() {
  const st = pushState(), on = st === 'on';
  if (st === 'none') return '';
  const box = el('div', 'bell'), text = el('div', '', el('b', '', 'Notifications'), el('small', '', pushNote || {
    install: 'Sur iPhone, ajouter d’abord l’app à l’écran d’accueil : Partager, puis « Sur l’écran d’accueil ».',
    denied: 'Bloquées dans les réglages du téléphone pour cette app.',
    on: 'À chaque nouveau message des avions et compagnies suivis, même app fermée.',
    ask: 'Être prévenu des nouveaux messages des avions et compagnies suivis.',
  }[st]));
  box.append(text);
  if (on || st === 'ask') {
    const b = el('button', 'switch', el('i', ''));
    b.type = 'button'; b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', String(on)); b.setAttribute('aria-label', 'Notifications des avions suivis');
    b.onclick = () => on ? disablePush() : enablePush();
    box.append(b);
  }
  return box;
}
async function refreshFollowed() {
  followAt = Date.now();
  if (!planes().length) return;
  polling = true;
  try { await followedNow(); } finally { polling = false; }
}
async function followedNow() {
  const id = run;
  for (const { q } of planes()) {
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
const FILES = ['/app.js', '/lib.js', '/styles.css'], RESUME = 'acars-resume', LAST = 'acars-reload';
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
  // Notification touchée alors que l'app est déjà ouverte.
  navigator.serviceWorker.addEventListener('message', e => { if (e.data?.q) search(e.data.q); });
  syncPush();
}
}
