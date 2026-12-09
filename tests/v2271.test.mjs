// v2.27.1 : analyse hors du fil principal, minutes non mesurées plafonnées, artistes vides (« NA ») ignorés.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

process.env.SONORA_DATA = mkdtempSync(join(tmpdir(), 'sonora-v2271-'));
process.env.YTDLP_PATH = '/bin/false';
process.env.PIPED_URL = '';
process.env.SONORA_MIX_WARM = '0';
process.env.SONORA_ANALYSE = '0';
const A = await import('../server/analyse.mjs');
const E = await import('../server/ecoute.mjs');
const M = await import('../server/musique-moods.mjs');
const mus = await import('../server/musique.mjs');

const RATE = 11025;
function clics(duree, bpm = 120) {
  const n = Math.round(duree * RATE);
  const pcm = new Int16Array(n);
  let s = 11;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff - 0.5; };
  const periode = RATE * 60 / bpm;
  for (let i = Math.round(RATE); i < n - RATE; i++) {
    const env = Math.exp(-(i % periode) / (RATE * 0.03));
    pcm[i] = Math.round(32767 * Math.max(-1, Math.min(1, 0.8 * (env * rnd() * 2 + 0.15 * Math.sin(2 * Math.PI * 220 * i / RATE)))));
  }
  return pcm;
}

// ---------- worker ----------
test('caracteristiquesIsolees: même résultat que le calcul direct', async () => {
  const pcm = clics(20);
  const direct = A.caracteristiques(pcm, RATE);
  const isole = await A.caracteristiquesIsolees(pcm, RATE);
  assert.deepEqual({ ...isole }, { ...direct });
  assert.equal(pcm.length, Math.round(20 * RATE), 'le PCM appelant reste intact (copie, pas transfert)');
});

test('caracteristiquesIsolees: ne bloque pas la boucle d\'événements', async () => {
  const pcm = clics(240);
  let max = 0, prec = performance.now();
  const t = setInterval(() => { const n = performance.now(); max = Math.max(max, n - prec); prec = n; }, 5);
  const c = await A.caracteristiquesIsolees(pcm, RATE);
  clearInterval(t);
  assert.ok(c.dur > 200);
  // Le calcul direct de 4 min bloque plusieurs centaines de ms ; isolé, la boucle reste réactive.
  assert.ok(max < 250, 'pause max de la boucle : ' + Math.round(max) + ' ms');
});

test('caracteristiquesIsolees: repli dans le fil principal si le thread ne peut pas démarrer', async () => {
  // Un Proxy ne se clone pas vers un thread (DataCloneError) : le calcul se fait alors ici, même résultat.
  const pcm = clics(6);
  const proxy = new Proxy(pcm, { get: (t, k) => { const v = t[k]; return typeof v === 'function' ? v.bind(t) : v; } });
  const c = await A.caracteristiquesIsolees(proxy, RATE);
  assert.deepEqual({ ...c }, { ...A.caracteristiques(pcm, RATE) });
});

// ---------- artistes vides ----------
test('normaliserArtiste: NA / N/A / Unknown → vide, vrais noms intacts', () => {
  for (const x of ['NA', 'na', ' N/A ', 'N.A', 'Unknown Artist', 'unknown', 'None', 'null', 'undefined', '-']) assert.equal(M.normaliserArtiste(x), '', x);
  assert.equal(M.normaliserArtiste('Nas'), 'nas');
  assert.equal(M.normaliserArtiste('NAV'), 'nav');
  assert.equal(M.normaliserArtiste('Natalia Lafourcade'), M.normaliser('Natalia Lafourcade'));
  assert.equal(M.normaliserArtiste('Artiste inconnu'), M.normaliser('Artiste inconnu'));
});

test('sqlArtisteConnu: même verdict que normaliserArtiste sur les valeurs vides courantes', () => {
  const d = new DatabaseSync(':memory:');
  d.exec('CREATE TABLE t (a TEXT)');
  const vals = ['NA', 'na', ' N/A ', 'Unknown Artist', 'unknown', 'none', '', '   ', null, 'Nas', 'NAV', 'Alpha', '-'];
  const ins = d.prepare('INSERT INTO t (a) VALUES (?)');
  for (const v of vals) ins.run(v);
  const ok = d.prepare('SELECT a FROM t WHERE ' + E.sqlArtisteConnu('a')).all().map((r) => r.a);
  assert.deepEqual(ok, ['Nas', 'NAV', 'Alpha']);
});

// ---------- secondes estimées ----------
function baseHisto() {
  const d = new DatabaseSync(':memory:');
  d.exec("CREATE TABLE history (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, video_id TEXT NOT NULL, title TEXT, artist TEXT, at TEXT DEFAULT (datetime('now')), duration INTEGER)");
  d.exec('CREATE TABLE track_meta (video_id TEXT PRIMARY KEY, duration INTEGER)');
  E.migrerEcoute(d);
  return d;
}

test('SQL_HISTO_SECONDES: mesuré tel quel, sinon durée bornée par le titre suivant et 30 min', () => {
  const d = baseHisto();
  const ins = d.prepare('INSERT INTO history (user_id, video_id, artist, at, duration, listened) VALUES (?, ?, ?, ?, ?, ?)');
  ins.run(1, 'LONGLONG001', 'X', '2026-03-01 10:00:00', 86400, null); // 24 h, abandonnée 5 min plus tard
  ins.run(1, 'MESURE00001', 'X', '2026-03-01 10:05:00', 200, 150); // mesurée
  ins.run(1, 'META0000001', 'X', '2026-03-01 10:10:00', null, null); // durée via track_meta, suivant 1 h après
  ins.run(1, 'LONGLONG002', 'X', '2026-03-01 11:10:00', 86400, null); // dernière : plafond 30 min
  ins.run(2, 'AUTRECOMPTE', 'X', '2026-03-01 10:01:00', 100, null); // autre compte : ne coupe pas le compte 1
  d.prepare('INSERT INTO track_meta (video_id, duration) VALUES (?, ?)').run('META0000001', 240);
  const s = Object.fromEntries(d.prepare('SELECT e.video_id AS v, e.s AS s FROM ' + E.SQL_HISTO_SECONDES + ' e').all(1).map((r) => [r.v, Math.round(r.s)]));
  assert.deepEqual(s, { LONGLONG001: 300, MESURE00001: 150, META0000001: 240, LONGLONG002: E.PLAFOND_NON_MESURE_S });
  const s2 = d.prepare('SELECT e.s AS s FROM ' + E.SQL_HISTO_SECONDES + ' e').all(2).map((r) => Math.round(r.s));
  assert.deepEqual(s2, [100]);
});

test('artistesZappes ignore « NA »', () => {
  const d = baseHisto();
  const ins = d.prepare("INSERT INTO history (user_id, video_id, artist, duration, listened, at) VALUES (1, ?, 'NA', 200, 5, datetime('now', '-1 day'))");
  for (let i = 0; i < 6; i++) ins.run('NAZAP00000' + i);
  assert.equal(E.artistesZappes(d, 1).size, 0);
});

// ---------- routes réelles (base de test) ----------
const d = mus.ouvrirBase();

test('recap / stats: vidéo de 24 h plafonnée, NA absent des artistes', async () => {
  const { Readable } = await import('node:stream');
  const req = (method, body, token) => { const r = Readable.from([JSON.stringify(body || {})]); r.method = method; r.headers = token ? { authorization: 'Bearer ' + token } : {}; return r; };
  const res = () => ({ code: 0, body: null, writeHead(c) { this.code = c; }, end(s) { this.body = JSON.parse(s); } });
  const call = async (method, route, body, token) => { const r = res(); mus.handleMusique(req(method, body, token), r, '/api/mus' + route.split('?')[0], new URL('http://x/api/mus' + route)); for (let i = 0; i < 200 && r.body === null; i++) await new Promise((x) => setTimeout(x, 10)); return r; };
  const reg = await call('POST', '/register', { username: 'plafond', password: 'motdepasse123' });
  const tok = reg.body.token;
  const u = mus.identifiants('plafond', 'motdepasse123').id;
  const ins = d.prepare('INSERT INTO history (user_id, video_id, title, artist, at, duration, listened) VALUES (?, ?, ?, ?, ?, ?, ?)');
  // Mars 2026 (UTC+1).
  ins.run(u, 'PLAF0000001', 'Live 24h', 'Finn', '2026-03-05 10:00:00', 86400, null); // suivi 4 min après → 240 s
  ins.run(u, 'PLAF0000002', 'Titre', 'Alpha', '2026-03-05 10:04:00', 200, 200);
  ins.run(u, 'PLAF0000003', 'Sans nom', 'NA', '2026-03-05 10:08:00', 180, 180);
  ins.run(u, 'PLAF0000004', 'Sans nom 2', 'NA', '2026-03-06 10:00:00', 180, 180);
  ins.run(u, 'PLAF0000005', 'Lofi 10h', 'Lofi', '2026-03-07 22:00:00', 36000, null); // dernière : 30 min
  const r = await call('GET', '/recap?month=2026-03&tz=60', null, tok);
  assert.equal(r.code, 200);
  const x = r.body;
  assert.equal(x.totals.plays, 5);
  assert.equal(x.totals.minutes, Math.round((240 + 200 + 180 + 180 + 1800) / 60));
  assert.equal(x.totals.artists, 3, 'Finn, Alpha, Lofi — NA ignoré');
  assert.ok(!x.topArtists.some((a) => a.artist === 'NA'));
  assert.equal(x.topArtists[0].artist, 'Lofi');
  assert.equal(x.topArtists[0].minutes, 30);
  assert.equal(x.newArtists, 3);
  assert.equal(x.bestDay.date, '2026-03-07');
  assert.equal(x.bestDay.minutes, 30);
  assert.deepEqual(x.ecoute, { mesures: 3, zaps: 0, finis: 3 });
  // Stats (fenêtre glissante) : mêmes règles, sur des écoutes récentes.
  const rec = d.prepare("INSERT INTO history (user_id, video_id, title, artist, at, duration, listened) VALUES (?, ?, ?, ?, datetime('now', ?), ?, ?)");
  rec.run(u, 'PLAF0000006', 'Live', 'Finn', '-2 hour', 86400, null); // suivi 1 h après → 3600 > 1800 → 1800
  rec.run(u, 'PLAF0000007', 'Sans nom', 'NA', '-1 hour', 200, 200);
  const s = await call('GET', '/stats', null, tok);
  if (s.code === 404) return;
  assert.equal(s.code, 200);
  assert.equal(s.body.totals.minutes, Math.round((1800 + 200) / 60));
  assert.ok(!s.body.topArtists.some((a) => a.artist === 'NA'));
  assert.deepEqual(s.body.topArtists.map((a) => a.artist), ['Finn']);
});

test('radioSync: un seed dont l\'artiste est « NA » ne lance pas une radio « NA »', () => {
  const u = mus.identifiants('plafond', 'motdepasse123').id;
  const ins = d.prepare("INSERT INTO history (user_id, video_id, title, artist, at) VALUES (?, ?, ?, 'NA', datetime('now', '-3 day'))");
  for (let i = 0; i < 8; i++) ins.run(u, 'RADIONA000' + i, 'Sans nom ' + i);
  const out = mus.radioSync(d, u, 'RADIONA0000', 20);
  assert.ok(!out.some((t) => t.seed === 'NA'), 'aucun titre étiqueté radio « NA »');
});

test('moods: « NA » n\'apparaît pas parmi les artistes de référence', () => {
  const u = mus.identifiants('plafond', 'motdepasse123').id;
  const ins = d.prepare("INSERT INTO history (user_id, video_id, title, artist, at, duration, listened) VALUES (?, ?, ?, ?, datetime('now', ?), 200, 190)");
  for (let i = 0; i < 12; i++) ins.run(u, 'MOODNA0000' + (i % 10), 'T' + i, 'NA', '-' + (i + 1) + ' hour');
  for (let i = 0; i < 4; i++) ins.run(u, 'MOODOK0000' + i, 'T' + i, 'Alpha', '-' + (i + 1) + ' hour');
  const v = mus.moodsPour(d, u, 'fr');
  const noms = JSON.stringify(v.artists || []);
  assert.ok(!/"NA"/i.test(noms), noms);
});
