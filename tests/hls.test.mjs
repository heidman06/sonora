// File HLS iOS : une 2e requête sur un segment en cours de génération doit recevoir le vrai son,
// pas du silence (bug v2.26 : la promesse partagée renvoyait un booléen au lieu du fichier).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleHls } from '../server/hls.mjs';

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const ffmpegOk = spawnSync(FFMPEG, ['-version'], { stdio: 'ignore' }).status === 0;

async function banc(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hls-test-'));
  const son = join(dir, 'son.m4a');
  spawnSync(FFMPEG, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=30', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', son]);
  const SON = readFileSync(son);
  const dataDir = join(dir, 'data');
  const appels = {};
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const m = /^\/musique\/dl\/(.{11})$/.exec(url.pathname);
    if (m) {
      appels[m[1]] = (appels[m[1]] || 0) + 1;
      if (m[1] === 'BBBBBBBBBBB') { setTimeout(() => res.writeHead(502).end('indisponible'), 100); return; }
      res.writeHead(200, { 'Content-Type': 'audio/mp4', 'Content-Length': SON.length });
      let i = 0;
      const tic = setInterval(() => { // ~2 s : génération « lente », comme un premier téléchargement
        if (i >= SON.length || res.destroyed) { clearInterval(tic); res.end(); return; }
        res.write(SON.subarray(i, i + 32000)); i += 32000;
      }, 120);
      return;
    }
    await handleHls(req, res, url.pathname, url, { port: srv.address().port, dataDir, ffmpeg: FFMPEG });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.close(); rmSync(dir, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + srv.address().port;
  const lire = (p, abandonApres) => new Promise((resolve) => {
    const req = http.get(base + p, (res) => {
      const bufs = [];
      let n = 0;
      res.on('data', (c) => { bufs.push(c); n += c.length; if (abandonApres && n >= abandonApres) { req.destroy(); resolve({ status: res.statusCode, octets: n }); } });
      res.on('end', () => resolve({ status: res.statusCode, octets: n, buf: Buffer.concat(bufs) }));
    });
    req.on('error', () => resolve({ status: 0, octets: 0 }));
  });
  return { lire, appels, hlsDir: join(dataDir, 'hls') };
}

test('segment demandé deux fois en parallèle : vrai son, aucun silence', { skip: !ffmpegOk && 'ffmpeg absent' }, async (t) => {
  const { lire, hlsDir } = await banc(t);
  const A = lire('/musique/hls/seg/AAAAAAAAAAA.ts?d=30', 1000); // AVPlayer : lit un peu puis coupe
  await new Promise((r) => setTimeout(r, 300));
  const B = await lire('/musique/hls/seg/AAAAAAAAAAA.ts?d=30');
  await A;
  assert.equal(B.status, 200);
  // 30 s de silence AAC 48 kb/s ≈ 190 ko ; le vrai son à 128 kb/s dépasse 450 ko.
  assert.ok(B.octets > 400000, 'segment concurrent trop petit (silence ?) : ' + B.octets);
  assert.deepEqual(readdirSync(hlsDir).filter((f) => f.includes('AAAAAAAAAAA')), ['AAAAAAAAAAA.ts']);
  const etat = JSON.parse((await lire('/musique/hls/etat/AAAAAAAAAAA')).buf.toString());
  assert.deepEqual(etat, { pret: true, silence: false, enCours: false });
});

test('titre indisponible : silence signalé à l\'app, relecture sans relancer le téléchargement', { skip: !ffmpegOk && 'ffmpeg absent' }, async (t) => {
  const { lire, appels } = await banc(t);
  const C = await lire('/musique/hls/seg/BBBBBBBBBBB.ts?d=30');
  assert.equal(C.status, 200);
  assert.ok(C.octets > 1000 && C.octets < 300000, 'silence attendu : ' + C.octets);
  const etat = JSON.parse((await lire('/musique/hls/etat/BBBBBBBBBBB')).buf.toString());
  assert.equal(etat.silence, true);
  const avant = appels.BBBBBBBBBBB;
  const D = await lire('/musique/hls/seg/BBBBBBBBBBB.ts?d=30');
  assert.equal(D.status, 200);
  assert.equal(appels.BBBBBBBBBBB, avant, 'la relecture du silence ne doit pas relancer yt-dlp');
});

test('état d\'un id invalide : 404', async (t) => {
  const res = { code: 0, writeHead(c) { this.code = c; return this; }, end() {} };
  await handleHls({ headers: {} }, res, '/musique/hls/etat/pas-un-id', new URL('http://x/musique/hls/etat/pas-un-id'), { port: 1, dataDir: tmpdir() });
  assert.equal(res.code, 404);
});
