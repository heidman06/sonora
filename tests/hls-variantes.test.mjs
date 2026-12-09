// File HLS iOS, volume égal : variante n (gain + blancs coupés, EXTINF coupé), variante a (gain seul
// si l'analyse arrive à temps, sinon brut figé), norm=0 = comportement d'avant, playlist stable.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, copyFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const ffmpegOk = spawnSync(FFMPEG, ['-version'], { stdio: 'ignore' }).status === 0;
const DATA = mkdtempSync(join(tmpdir(), 'hls-var-'));
process.env.SONORA_DATA = DATA;
process.env.YTDLP_PATH = '/bin/false';
process.env.PIPED_URL = '';
process.env.SONORA_MIX_WARM = '0';
const { handleHls } = await import('../server/hls.mjs');
const { ouvrirBase, fermerBase } = await import('../server/musique.mjs');
const A = await import('../server/analyse.mjs');

const V = 'VVVVVVVVVVV'; // en cache local, analysé avant la playlist → v=n
const Y = 'YYYYYYYYYYY'; // en cache local, pas encore analysé → v=a analysé à la volée
const X = 'XXXXXXXXXXX'; // pas en cache local, inconnu → v=a servi brut puis figé
const W = 'WWWWWWWWWWW';

let base = '';
let srv = null;
const MUS = join(DATA, 'musique');
const SON = join(DATA, 'son.m4a');

test.before(async () => {
  if (!ffmpegOk) return;
  mkdirSync(MUS, { recursive: true });
  // 2 s de silence, 26 s de son fort (modulé), 3 s de silence : 31 s.
  const expr = "if(between(t\\,2\\,28)\\,0.7*sin(2*PI*440*t)*(0.6+0.4*sin(2*PI*2*t))\\,0)";
  const r = spawnSync(FFMPEG, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'aevalsrc=exprs=' + expr + '|' + expr + ':d=31:s=44100', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', SON]);
  assert.equal(r.status, 0, String(r.stderr));
  for (const id of [V, Y]) { copyFileSync(SON, join(MUS, id + '.m4a')); writeFileSync(join(MUS, id + '.ok'), ''); }
  const octets = readFileSync(SON);
  srv = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (/^\/musique\/dl\/.{11}$/.test(url.pathname)) { res.writeHead(200, { 'Content-Type': 'audio/mp4', 'Content-Length': octets.length }).end(octets); return; }
    await handleHls(req, res, url.pathname, url, { port: srv.address().port, dataDir: DATA, ffmpeg: FFMPEG });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + srv.address().port;
  // Analyse de V par la vraie file d'analyse (pas d'insertion à la main).
  A.demarrerAnalyse({ dataDir: DATA, ouvrir: ouvrirBase, ffmpeg: FFMPEG });
  A.demanderAnalyse([V]);
  const a = await A.attendreAnalyse(ouvrirBase(), V, 60000);
  assert.ok(a, 'analyse de V');
});
test.after(() => { if (srv) srv.close(); fermerBase(); try { rmSync(DATA, { recursive: true, force: true }); } catch (e) {} });

const lire = (p) => new Promise((resolve) => {
  const t0 = Date.now();
  http.get(base + p, (res) => {
    const bufs = [];
    res.on('data', (c) => bufs.push(c));
    res.on('end', () => resolve({ status: res.statusCode, buf: Buffer.concat(bufs), ms: Date.now() - t0 }));
  }).on('error', () => resolve({ status: 0, buf: Buffer.alloc(0), ms: Date.now() - t0 }));
});
const lignes = (txt) => txt.trim().split('\n');
const segDe = (txt, id) => { const l = lignes(txt); const i = l.findIndex((x) => x.includes('/seg/' + id + '.ts')); return { extinf: l[i - 1], url: l[i] }; };

test('analyse de V : blancs et gain détectés', { skip: !ffmpegOk && 'ffmpeg absent' }, () => {
  const a = A.audioConnu(ouvrirBase(), [V]).get(V);
  assert.ok(a.intro > 1.5 && a.intro <= 2.05, 'intro ' + a.intro);
  assert.ok(a.outro >= 27.9 && a.outro < 28.8, 'outro ' + a.outro);
  assert.ok(a.gain < -1, 'gain ' + a.gain);
});

test('playlist : v=n avec EXTINF coupé, v=a pour les inconnus hors titre courant, cible = max', { skip: !ffmpegOk && 'ffmpeg absent' }, async () => {
  const r = await lire('/musique/hls/index.m3u8?ids=' + [V, W, X].join(',') + '&durs=31,200,31&cur=' + W);
  assert.equal(r.status, 200);
  const txt = r.buf.toString();
  const plan = A.audioConnu(ouvrirBase(), [V]).get(V);
  const sv = segDe(txt, V);
  const lg = Number(/#EXTINF:([0-9.]+),/.exec(sv.extinf)[1]);
  assert.ok(lg > 24 && lg < 27, 'durée coupée ' + lg);
  assert.ok(Math.abs(lg - (plan.outro - plan.intro)) < 0.01);
  assert.match(sv.url, /\?d=[0-9.]+&v=n$/);
  assert.equal(segDe(txt, W).url, '/musique/hls/seg/' + W + '.ts?d=200', 'titre courant inconnu : brut (démarrage rapide)');
  assert.equal(segDe(txt, X).url, '/musique/hls/seg/' + X + '.ts?d=31&v=a');
  assert.ok(txt.includes('#EXT-X-TARGETDURATION:200'));
  // Le lecteur et l'app lisent la même playlist : réponse identique.
  const r2 = await lire('/musique/hls/index.m3u8?ids=' + [V, W, X].join(',') + '&durs=31,200,31&cur=' + W);
  assert.equal(r2.buf.toString(), txt);
});

test('norm=0 : playlist d\'avant (durées entières, aucune variante)', { skip: !ffmpegOk && 'ffmpeg absent' }, async () => {
  const txt = (await lire('/musique/hls/index.m3u8?ids=' + [V, X].join(',') + '&durs=31,31&cur=' + V + '&norm=0')).buf.toString();
  assert.ok(!txt.includes('&v='));
  assert.equal(segDe(txt, V).extinf, '#EXTINF:31.000,');
  assert.equal(segDe(txt, V).url, '/musique/hls/seg/' + V + '.ts?d=31');
});

test('segment v=n : son coupé et ramené vers la cible, brut non généré', { skip: !ffmpegOk && 'ffmpeg absent' }, async () => {
  const txt = (await lire('/musique/hls/index.m3u8?ids=' + [V, X].join(',') + '&durs=31,31&cur=' + X)).buf.toString();
  const url = segDe(txt, V).url;
  const r = await lire(url);
  assert.equal(r.status, 200);
  assert.ok(r.buf.length > 100000, 'octets ' + r.buf.length);
  const f = join(DATA, 'hls', V + '.n.ts');
  assert.ok(existsSync(f), 'variante en cache');
  assert.ok(!existsSync(join(DATA, 'hls', V + '.ts')), 'pas de génération brute inutile');
  const sortie = await A.analyserFichier(f, { ffmpeg: FFMPEG });
  const annonce = Number(/d=([0-9.]+)/.exec(url)[1]);
  assert.ok(Math.abs(sortie.dur - annonce) < 0.35, 'durée réelle ' + sortie.dur + ' / annoncée ' + annonce);
  assert.ok(sortie.intro < 0.3, 'blanc de début coupé : ' + sortie.intro);
  assert.ok(Math.abs(sortie.lufs - A.CIBLE_LUFS) < 1.5, 'LUFS ' + sortie.lufs);
  // Relecture (plages AVPlayer) : servie depuis le cache, mêmes octets.
  const again = await lire(url);
  assert.ok(again.buf.equals(readFileSync(f)));
  const etat = JSON.parse((await lire('/musique/hls/etat/' + V)).buf.toString());
  assert.equal(etat.pret, true);
});

test('segment v=n annonçant une autre durée (analyse refaite) : servi brut malgré la variante en cache', { skip: !ffmpegOk && 'ffmpeg absent' }, async () => {
  assert.ok(existsSync(join(DATA, 'hls', V + '.n.ts')));
  const r = await lire('/musique/hls/seg/' + V + '.ts?d=31&v=n');
  assert.equal(r.status, 200);
  assert.ok(existsSync(join(DATA, 'hls', V + '.ts')), 'brut généré');
  assert.ok(r.buf.equals(readFileSync(join(DATA, 'hls', V + '.ts'))), 'octets du brut');
});

test('variante plus ancienne que l\'analyse : régénérée', { skip: !ffmpegOk && 'ffmpeg absent' }, async () => {
  const f = join(DATA, 'hls', V + '.n.ts');
  const avant = statSync(f).mtimeMs;
  ouvrirBase().prepare('UPDATE track_audio SET at = ? WHERE video_id = ?').run(Date.now() + 2000, V);
  const plan = A.audioConnu(ouvrirBase(), [V]).get(V);
  const r = await lire('/musique/hls/seg/' + V + '.ts?d=' + (Math.round((plan.outro - plan.intro) * 1000) / 1000).toFixed(3) + '&v=n');
  assert.equal(r.status, 200);
  await new Promise((x) => setTimeout(x, 300));
  assert.ok(statSync(f).mtimeMs > avant, 'fichier recréé');
});

test('segment v=a : analysé à la volée si l\'audio est en cache, gain seul (durée entière)', { skip: !ffmpegOk && 'ffmpeg absent' }, async () => {
  assert.equal(A.audioConnu(ouvrirBase(), [Y]).size, 0);
  const r = await lire('/musique/hls/seg/' + Y + '.ts?d=31&v=a');
  assert.equal(r.status, 200);
  const f = join(DATA, 'hls', Y + '.a.ts');
  assert.ok(existsSync(f), 'variante a en cache (' + r.ms + ' ms)');
  const sortie = await A.analyserFichier(f, { ffmpeg: FFMPEG });
  assert.ok(Math.abs(sortie.dur - 31) < 0.4, 'durée inchangée : ' + sortie.dur);
  assert.ok(Math.abs(sortie.lufs - A.CIBLE_LUFS) < 1.5, 'LUFS ' + sortie.lufs);
});

test('segment v=a sans audio local ni téléchargement : brut tout de suite, puis figé (mêmes octets)', { skip: !ffmpegOk && 'ffmpeg absent' }, async () => {
  const r = await lire('/musique/hls/seg/' + X + '.ts?d=31&v=a');
  assert.equal(r.status, 200);
  assert.ok(r.buf.length > 100000, 'vrai son : ' + r.buf.length);
  assert.ok(r.ms < 4000, 'aucune attente d\'analyse : ' + r.ms + ' ms');
  assert.ok(existsSync(join(DATA, 'hls', X + '.ts')));
  assert.ok(!existsSync(join(DATA, 'hls', X + '.a.ts')));
  const r2 = await lire('/musique/hls/seg/' + X + '.ts?d=31&v=a');
  assert.ok(r2.ms < 2000, 'figé : ' + r2.ms + ' ms');
  assert.ok(r2.buf.equals(r.buf) || r2.buf.equals(readFileSync(join(DATA, 'hls', X + '.ts'))));
});

test('segment v=a pendant un téléchargement : attend le fichier puis gain seul', { skip: !ffmpegOk && 'ffmpeg absent' }, async () => {
  const Z = 'ZZZZZZZZZZZ';
  writeFileSync(join(MUS, Z + '.m4a.part'), 'en cours');
  setTimeout(() => { copyFileSync(SON, join(MUS, Z + '.m4a')); writeFileSync(join(MUS, Z + '.ok'), ''); rmSync(join(MUS, Z + '.m4a.part'), { force: true }); }, 1200);
  const r = await lire('/musique/hls/seg/' + Z + '.ts?d=31&v=a');
  assert.equal(r.status, 200);
  assert.ok(existsSync(join(DATA, 'hls', Z + '.a.ts')), 'variante a (' + r.ms + ' ms)');
  assert.ok(!existsSync(join(DATA, 'hls', Z + '.ts')));
});
