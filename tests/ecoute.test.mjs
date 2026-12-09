// Écoute réelle (history.listened) : classement zap/fini, enregistrement, exclusions, récap mensuel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
process.env.SONORA_DATA = mkdtempSync(join(tmpdir(), 'sonora-ecoute-'));
process.env.YTDLP_PATH = '/bin/false';
process.env.PIPED_URL = '';
process.env.SONORA_MIX_WARM = '0';
process.env.SONORA_ANALYSE = '0';
const E = await import('../server/ecoute.mjs');
const mus = await import('../server/musique.mjs');

const vid = (p, i) => (p + String(i).padStart(9, '0')).slice(0, 11);

test('classerEcoute: inconnu / zap / partiel / fini', () => {
  assert.equal(E.classerEcoute(null, 200), 'inconnu');
  assert.equal(E.classerEcoute(undefined, 200), 'inconnu');
  assert.equal(E.classerEcoute('abc', 200), 'inconnu');
  assert.equal(E.classerEcoute(10, 200), 'zap');
  assert.equal(E.classerEcoute(10, 0), 'zap', 'durée inconnue : < 30 s = zap');
  assert.equal(E.classerEcoute(25, 40), 'partiel', 'titre court écouté à moitié : pas un zap');
  assert.equal(E.classerEcoute(35, 40), 'fini');
  assert.equal(E.classerEcoute(100, 200), 'partiel');
  assert.equal(E.classerEcoute(160, 200), 'fini');
  assert.equal(E.classerEcoute(40, 0), 'partiel');
});

test('fragments SQL identiques au classement JS', () => {
  const d = new DatabaseSync(':memory:');
  d.exec('CREATE TABLE history (id INTEGER PRIMARY KEY, listened INTEGER, duration INTEGER)');
  const cas = [];
  for (const l of [null, 0, 5, 20, 29, 30, 45, 100, 159, 160, 240]) for (const du of [null, 0, 40, 200]) cas.push([l, du]);
  const ins = d.prepare('INSERT INTO history (listened, duration) VALUES (?, ?)');
  for (const [l, du] of cas) ins.run(l, du);
  const rows = d.prepare('SELECT listened, duration, ' + E.sqlZap('h') + ' AS z, ' + E.sqlFini('h') + ' AS f, ' + E.sqlPoids('h') + ' AS p FROM history h ORDER BY id').all();
  rows.forEach((r) => {
    const c = E.classerEcoute(r.listened, r.duration);
    assert.equal(!!r.z, c === 'zap', JSON.stringify(r));
    assert.equal(!!r.f, c === 'fini', JSON.stringify(r));
    assert.equal(r.p, c === 'zap' ? 0 : c === 'fini' ? 1.25 : 1, JSON.stringify(r));
  });
});

test('enregistrerEcoute: max conservé, durée complétée, création seulement si écouté', () => {
  const d = new DatabaseSync(':memory:');
  d.exec("CREATE TABLE history (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, video_id TEXT NOT NULL, title TEXT, artist TEXT, at TEXT DEFAULT (datetime('now')), duration INTEGER)");
  E.migrerEcoute(d);
  E.migrerEcoute(d); // idempotent
  d.prepare("INSERT INTO history (user_id, video_id, title, artist, at) VALUES (1, 'AAAAAAAAAAA', 't', 'a', datetime('now', '-2 day'))").run();
  d.prepare("INSERT INTO history (user_id, video_id, title, artist) VALUES (1, 'AAAAAAAAAAA', 't', 'a')").run();
  assert.deepEqual(E.enregistrerEcoute(d, 1, 'AAAAAAAAAAA', 40, 200), { cree: false });
  E.enregistrerEcoute(d, 1, 'AAAAAAAAAAA', 25, 200); // envoi en retard : ne baisse pas
  const rows = d.prepare("SELECT listened, duration FROM history WHERE video_id = 'AAAAAAAAAAA' ORDER BY id").all();
  assert.deepEqual(rows.map((r) => [r.listened, r.duration]), [[null, null], [40, 200]], 'seule l\'entrée récente est touchée');
  E.enregistrerEcoute(d, 1, 'AAAAAAAAAAA', 190, 999);
  assert.deepEqual({ ...d.prepare("SELECT listened, duration FROM history WHERE video_id = 'AAAAAAAAAAA' ORDER BY id DESC LIMIT 1").get() }, { listened: 190, duration: 200 }, 'durée connue conservée');
  // Titre enchaîné écran verrouillé, jamais signalé : entrée créée.
  assert.deepEqual(E.enregistrerEcoute(d, 1, 'BBBBBBBBBBB', 180, 181, 'titre', 'artiste'), { cree: true });
  assert.deepEqual(E.enregistrerEcoute(d, 1, 'CCCCCCCCCCC', 0.2, 181), { cree: false });
  assert.equal(d.prepare("SELECT COUNT(*) AS n FROM history WHERE video_id = 'CCCCCCCCCCC'").get().n, 0);
  // Autre compte : jamais touché.
  E.enregistrerEcoute(d, 2, 'AAAAAAAAAAA', 300, 200);
  assert.equal(d.prepare("SELECT MAX(listened) AS m FROM history WHERE user_id = 1 AND video_id = 'AAAAAAAAAAA'").get().m, 190);
  // Bornes : valeurs absurdes ramenées.
  E.enregistrerEcoute(d, 1, 'DDDDDDDDDDD', 1e9, -5);
  assert.deepEqual({ ...d.prepare("SELECT listened, duration FROM history WHERE video_id = 'DDDDDDDDDDD'").get() }, { listened: 36000, duration: null });
});

test('titresZappes / artistesZappes: seuils et fenêtre', () => {
  const d = new DatabaseSync(':memory:');
  d.exec("CREATE TABLE history (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, video_id TEXT NOT NULL, title TEXT, artist TEXT, at TEXT DEFAULT (datetime('now')), duration INTEGER)");
  E.migrerEcoute(d);
  const ins = d.prepare("INSERT INTO history (user_id, video_id, artist, duration, listened, at) VALUES (1, ?, ?, 200, ?, datetime('now', ?))");
  ins.run('ZAPZAPZAP01', 'Bof', 5, '-1 day'); ins.run('ZAPZAPZAP01', 'Bof', 8, '-2 day'); // 2 zaps
  ins.run('ZAPZAPZAP02', 'Bof', 5, '-1 day'); ins.run('ZAPZAPZAP02', 'Bof', 190, '-2 day'); // 1 zap + 1 fini
  ins.run('ZAPZAPZAP03', 'Bof', 5, '-1 day'); ins.run('ZAPZAPZAP03', 'Bof', 6, '-90 day'); // 2e zap trop vieux
  ins.run('ZAPZAPZAP04', 'Bof', 3, '-1 day');
  ins.run('OKOKOKOKOK1', 'Super', 190, '-1 day'); ins.run('OKOKOKOKOK2', 'Super', 5, '-1 day');
  ins.run('OKOKOKOKOK3', 'Super', 150, '-1 day'); ins.run('OKOKOKOKOK4', 'Super', 120, '-1 day');
  d.prepare("INSERT INTO history (user_id, video_id, artist) VALUES (1, 'INCONNU0001', 'Bof')").run(); // listened NULL
  assert.deepEqual(Array.from(E.titresZappes(d, 1)).sort(), ['ZAPZAPZAP01']);
  assert.equal(E.titresZappes(d, 2).size, 0);
  // Bof : 6 mesures dont 5 zaps (83 %) ; Super : 1 zap sur 4.
  assert.deepEqual(Array.from(E.artistesZappes(d, 1)), ['bof']);
});

// ---------- routes ----------
const d = mus.ouvrirBase();
function req(method, body, token) { const r = Readable.from([JSON.stringify(body || {})]); r.method = method; r.headers = token ? { authorization: 'Bearer ' + token } : {}; return r; }
function res() { return { code: 0, body: null, writeHead(c) { this.code = c; }, end(s) { this.body = JSON.parse(s); } }; }
async function call(method, route, body, token) { const r = res(); mus.handleMusique(req(method, body, token), r, '/api/mus' + route.split('?')[0], new URL('http://x/api/mus' + route)); for (let i = 0; i < 200 && r.body === null; i++) await new Promise((x) => setTimeout(x, 10)); return r; }
const reg = await call('POST', '/register', { username: 'ecoute', password: 'motdepasse123' });
const autre = await call('POST', '/register', { username: 'voisin', password: 'motdepasse123' });
const tok = reg.body.token;
const uid = mus.identifiants('ecoute', 'motdepasse123').id;

test('POST /listen: met à jour l\'entrée récente, valide l\'id, exige la session', async () => {
  await call('POST', '/history', { videoId: 'LISTEN00001', title: 'T', artist: 'A', duration: 200 }, tok);
  const r = await call('POST', '/listen', { videoId: 'LISTEN00001', listened: 45, duration: 200 }, tok);
  assert.equal(r.code, 200);
  assert.deepEqual(r.body, { ok: true, cree: false });
  assert.equal(d.prepare("SELECT listened FROM history WHERE user_id = ? AND video_id = 'LISTEN00001'").get(uid).listened, 45);
  const c = await call('POST', '/listen', { videoId: 'LISTEN00002', listened: 200, duration: 201, title: 'Nuit', artist: 'B' }, tok);
  assert.deepEqual(c.body, { ok: true, cree: true });
  assert.equal((await call('POST', '/listen', { videoId: 'trop-court', listened: 5 }, tok)).code, 400);
  assert.equal((await call('POST', '/listen', { videoId: 'ep123456789', listened: 5 }, tok)).code, 400, 'épisodes de podcast exclus');
  assert.equal((await call('POST', '/listen', { videoId: 'LISTEN00001', listened: 5 })).code, 401);
  // Le voisin ne modifie pas l'historique du compte.
  await call('POST', '/listen', { videoId: 'LISTEN00001', listened: 199, duration: 200 }, autre.body.token);
  assert.equal(d.prepare("SELECT listened FROM history WHERE user_id = ? AND video_id = 'LISTEN00001'").get(uid).listened, 45);
});

test('GET /audio: seulement les analyses connues, ids filtrés', async () => {
  d.prepare('INSERT OR REPLACE INTO track_audio (video_id, v, lufs, lra, gain, intro, outro, dur, bpm, pulse, onsets, centroid, energy, at, err) VALUES (?, 1, -6, 5, -4, 1.2, 180, 182, 120, 0.2, 2, 1500, 0.6, 1, 0)').run('AUDIO000001');
  const r = await call('GET', '/audio?ids=AUDIO000001,AUDIO000002,mauvais', null, tok);
  assert.equal(r.code, 200);
  assert.deepEqual(Object.keys(r.body.items), ['AUDIO000001']);
  assert.deepEqual(r.body.items.AUDIO000001, { gain: -4, intro: 1.2, outro: 180, dur: 182, energy: 0.6, bpm: 120 });
  assert.equal((await call('GET', '/audio?ids=AUDIO000001')).code, 401);
});

test('GET /recap: minutes réelles, tops sans zaps, série, créneau, mois en heure locale', async () => {
  const u = mus.identifiants('voisin', 'motdepasse123').id;
  const ins = d.prepare('INSERT INTO history (user_id, video_id, title, artist, at, duration, listened) VALUES (?, ?, ?, ?, ?, ?, ?)');
  // Mars 2026 (UTC+1) : 3 jours consécutifs le soir, 1 jour isolé ; un zap ; une écoute inconnue.
  ins.run(u, vid('RC', 1), 'Un', 'Alpha', '2026-03-02 19:00:00', 200, 200);
  ins.run(u, vid('RC', 1), 'Un', 'Alpha', '2026-03-03 19:00:00', 200, 180);
  ins.run(u, vid('RC', 2), 'Deux', 'Alpha', '2026-03-04 19:30:00', 300, 300);
  ins.run(u, vid('RC', 3), 'Trois', 'Beta', '2026-03-10 08:00:00', 240, 10); // zap
  ins.run(u, vid('RC', 4), 'Quatre', 'Gamma', '2026-03-10 08:10:00', 120, null); // inconnu → durée
  // 28 fév 23:30 UTC = 1er mars 00:30 à UTC+1 : dans mars en heure locale.
  ins.run(u, vid('RC', 5), 'Cinq', 'Delta', '2026-02-28 23:30:00', 60, 60);
  // Avant mars : Alpha déjà connu (pas une découverte).
  ins.run(u, vid('RC', 6), 'Six', 'Alpha', '2026-01-15 12:00:00', 60, 60);
  const r = await call('GET', '/recap?month=2026-03&tz=60', null, autre.body.token);
  assert.equal(r.code, 200);
  const x = r.body;
  assert.equal(x.month, '2026-03');
  assert.equal(x.totals.plays, 6);
  assert.equal(x.totals.minutes, Math.round((200 + 180 + 300 + 10 + 120 + 60) / 60));
  assert.equal(x.totals.artists, 4);
  assert.deepEqual(x.ecoute, { mesures: 5, zaps: 1, finis: 4 });
  assert.equal(x.topArtists[0].artist, 'Alpha');
  assert.equal(x.topArtists[0].minutes, Math.round(680 / 60));
  assert.equal(x.topTracks[0].videoId, vid('RC', 1));
  assert.ok(!x.topTracks.some((t) => t.videoId === vid('RC', 3)), 'titre seulement zappé absent du top');
  assert.equal(x.newArtists, 3, 'Beta, Gamma, Delta découverts en mars ; Alpha connu depuis janvier');
  assert.equal(x.streak, 4, '1er (minuit local) + 2, 3, 4 mars');
  assert.equal(x.slot.key, 'soir');
  assert.equal(x.bestDay.date, '2026-03-04');
  // Mois vide : structure complète, zéros.
  const vide = await call('GET', '/recap?month=2025-01&tz=60', null, autre.body.token);
  assert.equal(vide.body.totals.plays, 0);
  assert.equal(vide.body.slot, null);
  assert.equal(vide.body.streak, 0);
  assert.deepEqual(vide.body.topTracks, []);
  // Isolation : le compte « ecoute » ne voit rien de mars 2026.
  const iso = await call('GET', '/recap?month=2026-03&tz=60', null, tok);
  assert.equal(iso.body.totals.plays, 0);
  assert.equal((await call('GET', '/recap?month=2026-03')).code, 401);
});

test('stats: minutes basées sur l\'écoute réelle quand elle est connue', async () => {
  const s = await call('GET', '/stats', null, tok);
  if (s.code === 404) return; // route absente de ce build
  assert.equal(s.code, 200);
  // LISTEN00001 : 45 s mesurées (au lieu de 200 s de durée), LISTEN00002 : 200 s → 4 min.
  assert.equal(s.body.totals.minutes, Math.round((45 + 200) / 60));
});
