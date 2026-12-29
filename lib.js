'use strict';
// Lecture des messages. Partagé par l'app et par le serveur, pour que les notifications suivent exactement
// les mêmes règles que l'affichage : mêmes messages écartés, mêmes blocs recollés, même rattachement aux vols.
{
// Retire les en-têtes techniques, sans toucher au contenu.
function clean(text) {
  let t = text.replace(/\r\n?/g, '\n').replace(/[^\S\n]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  if (/^\/[A-Z0-9]{7}\.TI2\//.test(t)) t = t.replace(/^\/[A-Z0-9]{7}\.TI2\//, '').replace(/[0-9A-F]{4}$/, '');
  t = t.replace(/^(QU|01)[A-Z0-9]{5,8}~\d([A-Z]{3}\d{8})?\s*/, '');               // adresse réseau en première ligne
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
  if (/\b(CTOT|SLOT|TSAT|TOBT|EOBT)\b/.test(up) && /(^|\D)([01]\d|2[0-3])[:H]?[0-5]\d(\D|$)/.test(up)) return true;   // créneaux, même très courts : « CTOT 1235 »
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
  ['ATC', (l, t) => /^(A1|B1|A2|B2|A3|B3|A4|B4)$/.test(l) || /\b(CLRD|CLEARED|SQUAWK|CTOT|SLOT|TSAT|TOBT|EOBT)\b/.test(t)],
  ['Météo', (l, t) => l === 'A9' || /\b(METAR|TAF|SIGMET|SPECI|ATIS|QNH)\b/.test(t)],
  ['Retard', (l, t) => /\b(DELAY|DELAYED|DLA|DLY|PLTDLA|LATE)\b/.test(t)],
  ['Technique', (l, t) => /\b(FAULT|FAIL|FAILED|INOP|MEL|ACMS|MAINT|MAINTENANCE)\b/.test(t) || /^#?CFB|^(FLR|WRN)\/|\bECAM\b/.test(t)],
];

// Aéroport : ne garder que la météo qui le concerne (pas celle d'un autre terrain citée dans le même message),
// une seule fois même si plusieurs avions ont reçu le même ATIS.
function weather(rows, icao) {
  const own = new RegExp(`\\b(${icao}\\b[^\\n]{0,24}\\b(ATIS|METAR|TAF|SPECI|ARR|DEP)\\b|(METAR|TAF|SPECI)( COR| AMD)? ${icao}\\b|ATIS ${icao}\\b)`);
  const best = new Map();
  for (const m of rows) {
    const up = m.text.toUpperCase();
    if (!own.test(up)) continue;
    const k = up.slice(up.search(own)).replace(/\s+/g, ' ').slice(0, 40);     // en-tête : terrain, ATIS et lettre, heure
    const o = best.get(k);
    if (!o || m.text.length > o.text.length) best.set(k, m);
  }
  return rows.filter(m => [...best.values()].includes(m)).map(m => ({ ...m, type: 'Météo' }));
}

// « Free text » : message écrit par quelqu'un (équipage, dispatch, escale), et non produit par un système.
const ROBOT = /MESSAGE AUTOMATIQUE|PKG INFO MSG|PARKING PREVIS|^\/[A-Z]{4,7}\.(DC|FS|OC|AD|TI|A)\d|^([A-Z]{4}\s+)*[A-Z]{4}-(SA|FT|FC|SP)\b|^(FLR|WRN)\/|^#?CFB|\bECAM\b|SIGNATURE RECEIVED|END OF LOADING|CONFIRM ATIS|\bATIS [A-Z]\b(?=[\s\S]*\b(RWY|QNH|TRL)\b)|LOADSHEET PRELIM|LDSHEET FINAL|\bZFW\b/;
const HUMAN = /FREE ?TEXT|DISPATCH MSG|\/(DSP|DEPT|DEST|OPS|MCC)\b|\b(BONJOUR|BJR|BONSOIR|BSR|HELLO|HI|DEAR|GOOD (MORNING|AFTERNOON|EVENING)|MERCI|THANKS|THANK YOU|THX|TKS|CDLT|SLTS|RGDS|REGARDS|PLS|PLEASE|SVP|BON VOL)\b/;
function isFree(m) {
  if (m.ev) return false;
  const t = m.text.toUpperCase();
  return !ROBOT.test(t) && (HUMAN.test(t) || m.type !== 'Météo' && m.type !== 'Chargement');
}

// Les longs messages partent en blocs de 220 caractères : lettres de bloc consécutives vers l'avion (C, D, E…),
// dernière lettre du numéro de message vers le sol (M30A, M30B…). Les blocs sont remis bout à bout.
const HEAD = /^(QU|01)[A-Z0-9]{5,8}~\d/;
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
        && (up ? n.block : n.no) === want && !HEAD.test(n.text) && n.text.slice(0, 24) !== m.text.slice(0, 24)      // même début : version complète du message, pas une suite
         && Date.parse(n.at) >= Date.parse(last.at) - 5000 && Date.parse(n.at) - Date.parse(last.at) < 60000);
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
  // Départs et arrivées bloc, décollages, atterrissages : pas affichés, mais gardés pour la carte (« Arrivé à… »).
  return { rows: rows.sort((a, b) => b.t - a.t), events: events.sort((a, b) => b.t - a.t), etas };
}

// Résumé d'un vol : destination, ETA ou arrivée, dernier message. Sert à la carte et aux avions suivis.
function summary(all, { rows: every, events = [], etas }) {
  const raw = own(all), rows = own(every);
  if (!raw.length) return null;
  const m = mainOf(raw), same = raw.filter(r => r.flight === m.flight && r.tail === m.tail);
  const down = own(events).find(r => r.flight === m.flight && r.tail === m.tail && /Atterrissage|Arrivée/.test(r.ev[0]));
  const last = rows[0];
  return {
    tail: m.tail, flight: m.flight, to: same.find(r => r.to)?.to || '', eta: etas.get(m.flight) || null,
    down: down ? { at: down.at2, name: down.ev[0] } : null,
    last: last ? { t: last.t, who: last.ev ? '' : last.dir === 'uplink' ? 'Sol' : 'Avion', text: last.ev ? `${last.ev[0]} ${last.ev[2] ? last.ev[2] + ' ' : ''}${last.ev[1]} UTC` : last.flat.slice(0, 120) } : null,
  };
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

globalThis.ACARS = { layout, join, mainOf, moment, build, summary, merge, ofFlight, own, readable, clean, event, etaOf, isFree, weather };
}
