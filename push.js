// Notifications des avions suivis : abonnements, surveillance et envoi (Web Push, sans service tiers).
// Le Worker « acars-cron » (dossier cron/) appelle /api/tick chaque minute. Base D1 « acars-push », liaison DB.
// Les clés d'envoi (VAPID) sont créées au premier usage et gardées dans la base, jamais dans ce dépôt public.

const EVERY = 55000;          // un avion est interrogé au plus une fois par minute
const BATCH = 5;              // avions par passage : au-delà, ils sont traités à tour de rôle
const SCAN = 10 * 60000;      // par callsign : fréquence de recherche de l'avion (requête lente chez Airframes)
const KEEP = 26 * 3600000;    // durée pendant laquelle un message déjà vu est retenu
const KEEP_FLEET = 4 * 3600000; // compagnie : beaucoup plus de messages, mais cherchés sur 1 h seulement
const FRESH = 3 * 3600000;    // un message plus ancien que cela, arrivé en retard, n'est pas notifié
const MAX = 10, DEVICES = 200;
// Seuls les services de notification des navigateurs sont acceptés.
const HOSTS = /^(web\.push\.apple\.com|[a-z0-9-]+\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com)$/;

const enc = new TextEncoder();
const b64 = buf => { let s = ''; for (const c of new Uint8Array(buf)) s += String.fromCharCode(c); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const concat = (...l) => { const o = new Uint8Array(l.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of l) { o.set(x, i); i += x.length; } return o; };

/* ---------- Envoi (RFC 8291 et 8292) ---------- */
async function vapid(env) {
  let row = await env.DB.prepare("SELECT v FROM meta WHERE k='vapid'").first();
  if (!row) {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const v = JSON.stringify({ pub: b64(await crypto.subtle.exportKey('raw', pair.publicKey)), jwk: await crypto.subtle.exportKey('jwk', pair.privateKey) });
    await env.DB.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES ('vapid', ?)").bind(v).run();
    row = await env.DB.prepare("SELECT v FROM meta WHERE k='vapid'").first();
  }
  return JSON.parse(row.v);
}
async function token(keys, aud, sub) {
  const key = await crypto.subtle.importKey('jwk', keys.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64(enc.encode('{"typ":"JWT","alg":"ES256"}')) + '.' + b64(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub })));
  return head + '.' + b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head)));
}
const hkdf = async (salt, secret, info, n) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']), n * 8));
export async function encrypt(p256dh, auth, text) {
  const theirs = unb64(p256dh), curve = { name: 'ECDH', namedCurve: 'P-256' };
  const pair = await crypto.subtle.generateKey(curve, true, ['deriveBits']);
  const ours = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', theirs, curve, false, []) }, pair.privateKey, 256));
  const ikm = await hkdf(unb64(auth), shared, concat(enc.encode('WebPush: info\0'), theirs, ours), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12) }, key, concat(enc.encode(text), new Uint8Array([2])));
  return concat(salt, new Uint8Array([0, 0, 16, 0, ours.length]), ours, new Uint8Array(body));
}
// Envoie à une liste d'appareils. Les abonnements résiliés sont supprimés.
async function send(env, site, devices, note) {
  if (!devices.length) return 0;
  const keys = await vapid(env), tokens = new Map(), text = JSON.stringify(note);
  const res = await Promise.all(devices.map(async d => {
    try {
      const aud = new URL(d.endpoint).origin;
      if (!tokens.has(aud)) tokens.set(aud, token(keys, aud, site));
      const r = await fetch(d.endpoint, {
        method: 'POST', body: await encrypt(d.p256dh, d.auth, text),
        headers: { 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '14400', urgency: 'high', authorization: `vapid t=${await tokens.get(aud)}, k=${keys.pub}` },
      });
      if (r.status === 404 || r.status === 410) await drop(env, d.id);
      else if (!r.ok) console.log('envoi refusé', r.status, (await r.text()).slice(0, 200));
      return r.ok;
    } catch (e) { console.log('envoi impossible', String(e)); return false; }
  }));
  return res.filter(Boolean).length;
}
const drop = (env, id) => env.DB.batch([env.DB.prepare('DELETE FROM follows WHERE sub=?').bind(id), env.DB.prepare('DELETE FROM subs WHERE id=?').bind(id), ...clean(env)]);
const clean = env => [env.DB.prepare('DELETE FROM watch WHERE q NOT IN (SELECT q FROM follows)')];

/* ---------- Abonnement d'un appareil ---------- */
async function subscribe(request, env, { json, parse }) {
  const b = await request.json().catch(() => null), s = b?.sub;
  let url;
  try { url = new URL(s.endpoint); } catch { return json({ error: 'format' }, 400); }
  const key = /^[A-Za-z0-9_-]{80,100}$/.test(s.keys?.p256dh || ''), auth = /^[A-Za-z0-9_-]{16,32}$/.test(s.keys?.auth || '');
  if (url.protocol !== 'https:' || !HOSTS.test(url.hostname) || s.endpoint.length > 1000 || !key || !auth || !Array.isArray(b.follows)) return json({ error: 'format' }, 400);
  // Chaque suivi : « AFR », ou { q: 'AFR', free: true } pour ne recevoir que le free text.
  const wish = new Map(b.follows.map(f => typeof f === 'string' ? { q: f } : f).filter(f => typeof f?.q === 'string')
    .map(f => [f.q.toUpperCase().replace(/\s+/g, ''), f.free ? 1 : 0]).filter(([q]) => parse(q)).slice(0, MAX)), follows = [...wish.keys()];
  const id = b64(await crypto.subtle.digest('SHA-256', enc.encode(s.endpoint)));
  if (!follows.length) { await drop(env, id); return json({ ok: true, ready: true }); }
  const known = await env.DB.prepare('SELECT (SELECT COUNT(*) FROM subs) AS n, (SELECT COUNT(*) FROM subs WHERE id=?) AS mine').bind(id).first();
  if (!known.mine && known.n >= DEVICES) return json({ error: 'quota' }, 429);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO subs (id, endpoint, p256dh, auth) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth').bind(id, s.endpoint, s.keys.p256dh, s.keys.auth),
    env.DB.prepare('DELETE FROM follows WHERE sub=?').bind(id),
    ...follows.map(q => env.DB.prepare('INSERT INTO follows (sub, q, free) VALUES (?,?,?)').bind(id, q, wish.get(q))),
    ...follows.map(q => env.DB.prepare('INSERT OR IGNORE INTO watch (q, next) VALUES (?,0)').bind(q)),
    ...clean(env),
  ]);
  if (b.hello) await send(env, new URL(request.url).origin, [{ id, endpoint: s.endpoint, p256dh: s.keys.p256dh, auth: s.keys.auth }], { title: 'Notifications activées', body: follows.length > 1 ? `${follows.length} suivis` : `${follows[0]} est suivi`, tag: 'hello' });
  return json({ ok: true, ready: await ready(env) });
}
const ready = async env => Date.now() - Number((await env.DB.prepare("SELECT v FROM meta WHERE k='tick'").first())?.v || 0) < 10 * 60000;

/* ---------- Surveillance ---------- */
const HOUR = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const line = m => m.ev ? `${m.ev[0]} ${m.ev[2] ? m.ev[2] + ' ' : ''}${m.ev[1]} UTC` : `${m.dir === 'uplink' ? 'Sol' : 'Avion'} ${HOUR.format(m.t)} UTC\n${m.text.replace(/[ \t]+/g, ' ').replace(/\n\s*/g, '\n')}`;

// Messages lisibles récents d'un suivi, avec les mêmes règles que l'app.
async function rows(env, w, { parse, query }) {
  // L'accès avec clé est limité à 500 requêtes par jour : s'il a fallu s'en servir, espacer les passages.
  const recent = async q => { const d = await query(env, q, 'recent', undefined, { spare: true }); w.keyed ||= d.keyed; return d.messages; };
  const A = globalThis.ACARS, who = parse(w.q), now = Date.now();
  if (who.field === 'airport') return A.weather(A.build(await recent(who)).rows, who.code);
  if (who.field !== 'callsign') return A.build(await recent(who)).rows;
  let hits = [];
  if (!w.tail || now - w.scan >= SCAN) {
    hits = await recent(who);
    w.scan = now;
    w.tail = hits.find(m => m.tail)?.tail || w.tail;
  }
  if (!w.tail) return [];
  const air = await recent({ field: 'tail', values: [w.tail] });
  return A.build(A.merge(A.own(A.ofFlight(air, hits, who.as)), hits)).rows;
}

async function watch(env, site, w, tools) {
  const now = Date.now(), old = w.seen ? JSON.parse(w.seen) : null;
  let list;
  try { list = await rows(env, w, tools); }
  catch (e) {
    // Airframes lent ou limite atteinte : nouvel essai un peu plus tard, sans rien perdre.
    await env.DB.prepare('UPDATE watch SET next=?, scan=? WHERE q=?').bind(now + (e.wait ? e.wait * 1000 : 120000), w.scan, w.q).run();
    if (!e.code) console.log('surveillance', w.q, String(e));
    return 0;
  }
  // Premier passage : ce qui existe déjà est retenu sans notification.
  const fresh = old ? list.filter(m => !old[m.key] && now - m.t < FRESH) : [];
  const kind = tools.parse(w.q).field, fleet = kind === 'airline' || kind === 'airport', keepFor = fleet ? KEEP_FLEET : KEEP;
  const seen = Object.fromEntries(Object.entries(old || {}).filter(([, t]) => now - t < keepFor));
  let changed = !old;
  for (const m of list) if (!seen[m.key]) { seen[m.key] = m.t; changed = true; }
  // Noté avant l'envoi : en cas de panne, mieux vaut un message manqué qu'une notification répétée chaque minute.
  await env.DB.prepare('UPDATE watch SET scan=?, tail=?, seen=COALESCE(?, seen), next=MAX(next, ?) WHERE q=?').bind(w.scan, w.tail, changed ? JSON.stringify(seen) : null, w.keyed ? now + 600000 : 0, w.q).run();
  if (!fresh.length) return 0;
  const { results } = await env.DB.prepare('SELECT s.*, f.free FROM subs s JOIN follows f ON f.sub=s.id WHERE f.q=?').bind(w.q).all();
  // Deux envois : tout, ou seulement le free text, selon le choix fait pour ce suivi sur chaque appareil.
  const sent = await Promise.all([[0, fresh], [1, fresh.filter(globalThis.ACARS.isFree)]].map(([free, msgs]) =>
    msgs.length ? send(env, site, results.filter(d => (d.free ? 1 : 0) === free).slice(0, 40), compose(w.q, fleet, msgs)) : 0));
  return sent[0] + sent[1];
}
function compose(q, fleet, fresh) {
  const plus = n => n > 0 ? `\n+ ${n} autre${n > 1 ? 's' : ''}` : '';
  // Compagnie : une seule notification, remplacée à chaque passage, avec les derniers messages sur une ligne chacun.
  if (fleet) {
    const one = m => `${m.flight || m.tail} : ${m.ev ? line(m) : m.text.replace(/\s+/g, ' ').slice(0, 90)}`;
    return { title: `${q}, ${fresh.length > 1 ? fresh.length + ' nouveaux messages' : 'nouveau message'}`, body: fresh.slice(0, 4).map(one).join('\n') + plus(fresh.length - 4), q, tag: 'fleet-' + q };
  }
  const top = fresh[0], other = [top.flight, top.tail].find(x => x && x.replace(/-/g, '') !== q.replace(/-/g, ''));
  const body = line(top).slice(0, 400) + plus(fresh.length - 1);
  return { title: other ? `${q} (${other})` : q, body, q, tag: String(top.id) };
}

// Essaie la clé Airframes une fois, à son installation ou à son remplacement. Résultat dans meta, ligne « airframes ».
async function checkKey(env, { query }) {
  const key = env.AIRFRAMES_KEY?.trim();
  if (!key) return;
  const id = b64(await crypto.subtle.digest('SHA-256', enc.encode(key))).slice(0, 8) + 'b';
  const old = (await env.DB.prepare("SELECT v FROM meta WHERE k='airframes'").first())?.v;
  if (old?.startsWith(id)) return;
  let res = 'ok';
  const trace = [];
  try { await query(env, { field: 'tail', values: ['F-HEPA'] }, 'recent', undefined, { only: 'key', trace }); } catch (e) { res = [e.code || 'erreur', key.length + ' car.', ...trace].join(' | '); }
  await env.DB.prepare("INSERT INTO meta (k, v) VALUES ('airframes', ?1) ON CONFLICT(k) DO UPDATE SET v=?1").bind(`${id} ${res}`).run();
}

// Passage de surveillance. Peut être appelé par n'importe qui sans effet : chaque avion n'est pris qu'une fois par minute.
async function tick(request, env, tools) {
  const now = Date.now();
  const { results } = await env.DB.prepare('UPDATE watch SET next=? WHERE q IN (SELECT q FROM watch WHERE next<=? ORDER BY next LIMIT ?) RETURNING q, tail, scan, seen').bind(now + EVERY, now, BATCH).all();
  await env.DB.prepare("INSERT INTO meta (k, v) VALUES ('tick', ?1) ON CONFLICT(k) DO UPDATE SET v=?1 WHERE CAST(v AS INTEGER) < ?2").bind(String(now), now - 50000).run();
  await checkKey(env, tools);
  const sent = await Promise.all(results.map(w => watch(env, new URL(request.url).origin, w, tools)));
  return tools.json({ ok: true, checked: results.length, sent: sent.reduce((a, b) => a + b, 0) });
}

export async function push(request, env, path, tools) {
  if (!env.DB) return tools.json({ error: 'indisponible' }, 503);
  if (path === '/api/tick') return tick(request, env, tools);
  if (request.method === 'GET') return tools.json({ key: (await vapid(env)).pub, ready: await ready(env) });
  if (request.method === 'POST') return subscribe(request, env, tools);
  return tools.json({ error: 'format' }, 405);
}
