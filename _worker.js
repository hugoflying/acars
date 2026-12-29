// Cloudflare Pages : sert l'app et relaie la recherche vers Airframes.
// Clé API (facultative pour l'instant) : variable secrète AIRFRAMES_KEY du projet Pages.
// Elle reste sur le serveur et n'est jamais envoyée au téléphone.

import './lib.js';
import { push } from './push.js';

const API = 'https://api.airframes.io/v1/messages/search';
const LIMIT = 100;
// Labels techniques ou chiffrés, jamais lisibles : écartés dès la requête.
const SKIP = ['_d', 'Q0', 'SQ', 'SA', 'MA', ':;', 'AA', 'BA', 'A0', 'B0', 'A6', 'B6', 'B9'];
// Sur toute une compagnie, ces labels (positions, mesures moteur, comptes rendus automatiques) noieraient le reste.
// Ils restent disponibles en ouvrant l'avion.
const BULK = [...SKIP, 'H1', '2F', '1G', '2T', '2N', '26'];
// Fenêtres de recherche, en heures avant maintenant : [début, fin]. 3 jours au total.
// L'immatriculation se cherche d'un coup. Le callsign n'est pas indexé chez Airframes : une journée entière peut
// dépasser leur délai de 20 s, alors qu'une tranche de 6 h répond en 2 à 3 s. L'app en demande plusieurs à la fois.
const SLICES = Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['t' + i, [(i + 1) * 6, i * 6]]));
// Toute une compagnie : 24 h par tranches de 2 h, chargées dans l'ordre à la demande.
const HOURS = Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['h' + i, [(i + 1) * 2, i * 2]]));
const WINDOWS = { tail: { recent: [24, 0], all: [72, 0] }, callsign: { recent: [6, 0], ...SLICES }, airline: { recent: [1, 0], ...HOURS }, airport: { recent: [1, 0], ...HOURS } };
const PLAN = { tail: ['all'], airline: Object.keys(HOURS), airport: Object.keys(HOURS), callsign: Object.keys(SLICES) };

// Codes IATA / OACI : les messages utilisent surtout la forme IATA (FR06AE pour RYR6AE).
const AIRLINES = 'FR RYR,RK RUK,RR RYS,W6 WZZ,W4 WMT,W9 WUK,H4 HYS,5F FIA,AF AFR,U2 EZY,EC EJU,DS EZS,V7 VOE,VY VLG,TO TVF,HV TRA,BA BAW,LH DLH,KL KLM,IB IBE,TP TAP,AZ ITY,LX SWR,OS AUA,SN BEL,SK SAS,EI EIN,AT RAM,TK THY,EK UAE,QR QTR,DL DAL,UA UAL,AA AAL,AC ACA,BT BTI,LO LOT,A3 AEE,PC PGT'
  .split(',').map(x => x.split(' '));

const NAMES = { RYR: 'Ryanair', RUK: 'Ryanair UK', RYS: 'Buzz', WZZ: 'Wizz Air', WMT: 'Wizz Air Malta', WUK: 'Wizz Air UK', HYS: 'HiSky', FIA: 'FlyOne', AFR: 'Air France', EZY: 'easyJet', EJU: 'easyJet Europe', EZS: 'easyJet Switzerland', VOE: 'Volotea', VLG: 'Vueling', TVF: 'Transavia France', TRA: 'Transavia', BAW: 'British Airways', DLH: 'Lufthansa', KLM: 'KLM', IBE: 'Iberia', TAP: 'TAP Air Portugal', ITY: 'ITA Airways', SWR: 'Swiss', AUA: 'Austrian', BEL: 'Brussels Airlines', SAS: 'SAS', EIN: 'Aer Lingus', RAM: 'Royal Air Maroc', THY: 'Turkish Airlines', UAE: 'Emirates', QTR: 'Qatar Airways', DAL: 'Delta', UAL: 'United', AAL: 'American Airlines', ACA: 'Air Canada', BTI: 'airBaltic', LOT: 'LOT', AEE: 'Aegean', PGT: 'Pegasus' };

export function parse(input) {
  const raw = String(input || '').toUpperCase().replace(/\s+/g, '');
  if (!/^[A-Z0-9-]{2,10}$/.test(raw)) return null;
  // Aéroport : code OACI de 4 lettres (LFPG, EGLL…). Sert à retrouver METAR, TAF et D-ATIS.
  if (/^[A-Z]{4}$/.test(raw)) return { field: 'airport', code: raw, name: 'Météo', values: [raw] };
  // Compagnie : code OACI (AFR), ou code IATA connu (AF).
  const fleet = AIRLINES.find(p => p.includes(raw)) || (/^[A-Z]{3}$/.test(raw) ? [raw, raw] : null);
  if (fleet) return { field: 'airline', name: NAMES[fleet[1]] || '', code: fleet[1], values: [...new Set([fleet[1], fleet[0]])] };
  if (raw.length < 3) return null;
  const s = raw.replace(/-/g, '');
  const cs = /^([A-Z]{3}|[A-Z]{2}|[A-Z]\d|\d[A-Z])0*(\d[A-Z0-9]{0,4})$/.exec(s);
  const tailLike = raw.includes('-') || /^N[1-9]\d{0,4}[A-Z]{0,2}$/.test(s) || /^(JA\d{3,4}[A-Z]?|HL\d{4})$/.test(s);
  if (cs && cs[2].length <= 4 && !tailLike) {
    const pair = AIRLINES.find(p => p.includes(cs[1])) || [cs[1]];
    const n = cs[2];
    const nums = new Set([n, n.padStart(3, '0'), n.padStart(4, '0'), n.replace(/^\d+/, d => d.padStart(4, '0'))]);
    return { field: 'callsign', as: ident(s), number: cs[1].length === 2 && /^\d+$/.test(n), values: [...new Set(pair.flatMap(c => [...nums].flatMap(x => [c + x, (c + x).padEnd(8)])))] };   // certains sont complétés par des espaces
  }
  if (s.length < 4) return null;
  // Avec ou sans tiret, quelle que soit la saisie : F-HBAB, EI-ENF, N123AB.
  return { field: 'tail', values: [...new Set([raw, s, s[0] + '-' + s.slice(1), s.slice(0, 2) + '-' + s.slice(2)])] };
}

// Les messages portent le callsign saisi à bord, avec le code IATA (FR06AE), qu'Airframes présente comme un numéro
// de vol. Il est toujours remis sous sa forme de callsign (RYR6AE, AFR841). Le numéro commercial n'est pas transmis.
export function ident(id) {
  const m = /^([A-Z]{3}|[A-Z]{2}|[A-Z]\d|\d[A-Z])0*(\d[A-Z0-9]*)$/.exec(String(id || '').toUpperCase().trim());
  if (!m) return String(id || '').trim();
  const pair = AIRLINES.find(p => p[0] === m[1]);
  return (pair ? pair[1] : m[1]) + m[2];
}

export function slim(m) {
  const f = m.flight || {}, a = m.airframe || {};
  return {
    id: m.id,
    at: m.createdAt || m.timestamp,
    tail: a.tail || m.tail || '',
    // L'identifiant écrit dans le message prime : le vol rattaché par Airframes peut être celui d'un autre tronçon.
    flight: ident(m.flightNumber || f.flight),
    to: f.destinationAirport || m.destinationAirport || '',
    label: m.label || '',
    text: m.text || '',
    dir: m.linkDirection || '',
    block: m.blockId || '',
    no: m.messageNumber || '',
  };
}

const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
});

// Une requête Airframes. Renvoie { messages, next }, ou lève une erreur { code, status, wait }.
const fail = (code, status, wait) => Object.assign(new Error(code), { code, status, wait });
// Deux accès : sans clé (60 requêtes par minute) et avec la clé AIRFRAMES_KEY (10 par minute, 500 par jour en gratuit).
// Le premier sert d'abord, la clé prend le relais s'il est refusé. Tant qu'il est bloqué, l'ordre est inversé.
let openUntil = 0;
// Façons d'envoyer la clé : la documentation et le site d'Airframes ne disent pas la même chose selon les versions.
const STYLES = [k => ({ authorization: 'Bearer ' + k }), k => ({ 'x-api-key': k })];
let style = 0;
async function ask(env, body, { only, spare, trace } = {}) {
  const key = env.AIRFRAMES_KEY?.trim();
  const ways = only === 'key' ? [true] : !key ? [false] : !spare && Date.now() < openUntil ? [true, false] : [false, true];
  let first;
  for (const keyed of ways) {
    // La surveillance ne puise pas dans le quota de la clé pour un simple trop-plein : elle réessaie une minute après.
    if (keyed && spare && first?.code === 'quota') continue;
    let r, err;
    try {
      for (let n = 0; n < (keyed ? STYLES.length : 1); n++) {
        r = await fetch(API, {
          method: 'POST', body, signal: AbortSignal.timeout(28000),
          headers: { 'content-type': 'application/json', accept: 'application/json', ...(keyed ? STYLES[style](key) : {}) },
        });
        if (!keyed || r.status !== 401 && r.status !== 403) break;
        trace?.push(`${style}:${r.status} ${(await r.clone().text()).replaceAll(key, '***').slice(0, 160)}`);
        style = (style + 1) % STYLES.length;
      }
      if (r.status === 401 || r.status === 403) err = fail('cle', 502);
      else if (r.status === 422) err = fail('lent', 504);
      else if (r.status === 429) err = fail('quota', 429, Number(r.headers.get('retry-after')) || undefined);
      else if (!r.ok) err = fail('indisponible', 502);
    } catch (e) { err = fail(e?.name === 'TimeoutError' ? 'lent' : 'indisponible', 502); }
    if (!err) return { r, keyed };
    if (!keyed && (err.code === 'quota' || err.code === 'cle')) openUntil = Date.now() + (err.code === 'cle' ? 600 : Math.min(err.wait || 60, 600)) * 1000;
    first ||= err;
    if (err.code === 'lent') break;              // recherche trop lourde : l'autre accès n'irait pas plus vite
  }
  throw first;
}
export async function query(env, who, name, before, opts) {
  const win = WINDOWS[who.field][name], iso = h => new Date(Date.now() - h * 3600000).toISOString();
  const { r, keyed } = await ask(env, JSON.stringify({
    query: who.field === 'airport' ? { group: 'all', children: [{ field: 'text', op: 'word', value: who.code },
      { group: 'any', children: [{ field: 'wxobs', op: 'is', value: true }, ...['ATIS', 'METAR', 'TAF', 'SPECI'].map(w => ({ field: 'text', op: 'word', value: w }))] }, { field: 'dir', op: 'is', value: 'uplink' },
      // Pas les clairances, ni les demandes d'ATIS de l'équipage : seulement la météo reçue par l'avion.
      { field: 'label', op: 'in', value: ['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4', 'B9', 'A0', 'B0', '_d', 'SQ', 'Q0', 'H1', '2F'], negate: true }] }
    : { group: 'all', children: [{ field: who.field, op: 'in', value: who.values }, { field: 'text', op: 'exists' },
      // Par callsign, même un message codé est utile : il donne l'immatriculation, qui sert à charger le reste.
      ...(who.field !== 'callsign' ? [{ field: 'label', op: 'in', value: who.field === 'airline' ? BULK : SKIP, negate: true }] : [])] },
    since: iso(win[0]), ...(win[1] ? { until: iso(win[1]) } : {}), limit: LIMIT, before_id: before,
  }), opts);
  const d = await r.json().catch(() => null);
  if (!Array.isArray(d?.messages)) throw fail('indisponible', 502);
  return {
    keyed,
    // Par callsign, ne garder que les messages qui portent exactement ce callsign.
    messages: d.messages.map(slim).filter(m => !who.as || m.flight === who.as),
    next: who.field !== 'callsign' && d.messages.length >= LIMIT ? d.next_before_id : null,
  };
}

async function messages(request, env) {
  if (request.method !== 'GET') return json({ error: 'format' }, 405);
  const p = new URL(request.url).searchParams;
  const who = parse(p.get('q'));
  if (!who) return json({ error: 'format' }, 400);
  const plan = PLAN[who.field], name = p.get('win') || plan[0];
  if (!Object.hasOwn(WINDOWS[who.field], name)) return json({ error: 'format' }, 400);
  const before = /^\d{1,18}$/.test(p.get('before') || '') ? Number(p.get('before')) : undefined;
  try {
    const d = await query(env, who, name, before);
    return json({ field: who.field, as: who.as, number: who.number, name: who.name, code: who.code, messages: d.messages, next: d.next, plan });
  } catch (e) {
    if (!e.code) throw e;
    return json({ error: e.code, wait: e.wait }, e.status);
  }
}

export default {
  fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (path === '/api/messages') return messages(request, env);
    if (path === '/api/push' || path === '/api/tick') return push(request, env, path, { json, parse, query });
    return env.ASSETS.fetch(request);
  },
};
