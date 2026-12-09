// Analyse audio (volume, silences, tempo, énergie) : fonctions pures + passage ffmpeg réel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as A from '../server/analyse.mjs';

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const ffmpegOk = spawnSync(FFMPEG, ['-version'], { stdio: 'ignore' }).status === 0;
const RATE = 11025;

// Piste de clics : `silenceDebut` s muettes, bursts de bruit décroissant tous les 60/bpm s, `silenceFin` s muettes.
function clics({ bpm = 120, duree = 30, silenceDebut = 0, silenceFin = 0, amp = 0.8, graine = 7 } = {}) {
  const n = Math.round(duree * RATE);
  const pcm = new Int16Array(n);
  let s = graine;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff - 0.5; };
  const periode = RATE * 60 / bpm;
  const d0 = Math.round(silenceDebut * RATE), d1 = n - Math.round(silenceFin * RATE);
  for (let i = d0; i < d1; i++) {
    const phase = (i - d0) % periode;
    const env = Math.exp(-phase / (RATE * 0.03));
    const ton = 0.15 * Math.sin(2 * Math.PI * 220 * i / RATE); // fond continu, pas de silence entre les clics
    pcm[i] = Math.round(32767 * Math.max(-1, Math.min(1, amp * (env * rnd() * 2 + ton))));
  }
  return pcm;
}
function wav(pcm, rate = RATE) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length * 2, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length * 2, 40);
  return Buffer.concat([h, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.length * 2)]);
}

test('caracteristiques: silences de début/fin, tempo 120, attaques', () => {
  const c = A.caracteristiques(clics({ bpm: 120, duree: 30, silenceDebut: 1.5, silenceFin: 2 }));
  assert.ok(Math.abs(c.dur - 30) < 0.01, 'dur ' + c.dur);
  // Prudent : ne coupe jamais dans la musique, laisse au plus ~0,4 s de silence.
  assert.ok(c.intro <= 1.5 && c.intro > 1.1, 'intro ' + c.intro);
  assert.ok(c.outro >= 28 && c.outro < 28.7, 'outro ' + c.outro);
  assert.ok(Math.abs(c.bpm - 120) < 4, 'bpm ' + c.bpm);
  assert.ok(c.onsets > 1.5 && c.onsets < 2.6, 'onsets ' + c.onsets);
  assert.ok(c.pulse > 0 && c.pulse <= 1);
  assert.ok(c.rmsDb < 0 && c.rmsDb > -40, 'rmsDb ' + c.rmsDb);
});

test('caracteristiques: tempo plus rapide détecté plus rapide', () => {
  const lent = A.caracteristiques(clics({ bpm: 90, duree: 30 }));
  const vite = A.caracteristiques(clics({ bpm: 140, duree: 30 }));
  assert.ok(Math.abs(lent.bpm - 90) < 4, 'lent ' + lent.bpm);
  assert.ok(Math.abs(vite.bpm - 140) < 5, 'vite ' + vite.bpm);
  assert.ok(vite.onsets > lent.onsets);
});

test('caracteristiques: silence total et entrée trop courte sans exception', () => {
  const muet = A.caracteristiques(new Int16Array(RATE * 10));
  assert.equal(muet.intro, 0);
  assert.equal(muet.outro, muet.dur);
  assert.equal(muet.rmsDb, -90);
  const court = A.caracteristiques(new Int16Array(100));
  assert.equal(court.bpm, 0);
  assert.equal(court.outro, court.dur);
});

test('energie: bornée 0..1, monotone sur les critères', () => {
  const calme = A.energie({ onsets: 0.8, bpm: 70, centroid: 700, lra: 14, lufs: -20, pulse: 0.02 });
  const fort = A.energie({ onsets: 4.5, bpm: 150, centroid: 2500, lra: 3, lufs: -6, pulse: 0.4 });
  assert.equal(calme, 0);
  assert.equal(fort, 1);
  const mid = A.energie({ onsets: 2.5, bpm: 110, centroid: 1500, lra: 8, lufs: -10, pulse: 0.2 });
  assert.ok(mid > calme && mid < fort);
  assert.ok(A.energie({ onsets: 3, bpm: 110, centroid: 1500, lra: 8, lufs: -10, pulse: 0.2 }) > mid);
  // Valeurs manquantes : neutres, pas de NaN.
  const vide = A.energie({});
  assert.ok(Number.isFinite(vide) && vide >= 0 && vide <= 1);
});

test('gainPour: baisse seulement, plafond -14 dB, zone morte 0,5 dB', () => {
  assert.equal(A.CIBLE_LUFS, -10);
  assert.equal(A.gainPour(-5), -5);
  assert.equal(A.gainPour(-10), 0);
  assert.equal(A.gainPour(-9.6), 0);
  assert.equal(A.gainPour(-30), 0, 'jamais d\'amplification');
  assert.equal(A.gainPour(-2.3), -7.7);
  assert.equal(A.gainPour(5), -14);
  assert.equal(A.gainPour(null), 0);
  assert.equal(A.gainPour(NaN), 0);
});

test('lireResume: résumé ebur128, -inf et valeurs absurdes rejetées', () => {
  const s = '[Parsed_ebur128_0 @ 0x1] t: 1 M: -20 S: -20 I: -30.0 LUFS LRA: 0.0 LU\n[Parsed_ebur128_0 @ 0x1] Summary:\n\n  Integrated loudness:\n    I:          -8.3 LUFS\n    Threshold: -18.5 LUFS\n\n  Loudness range:\n    LRA:         5.2 LU\n';
  assert.deepEqual(A.lireResume(s), { lufs: -8.3, lra: 5.2 });
  assert.deepEqual(A.lireResume('Summary:\n I: -inf LUFS\n LRA: 0.0 LU'), { lufs: null, lra: 0 });
  assert.deepEqual(A.lireResume('Summary:\n I: -70.5 LUFS'), { lufs: null, lra: null });
  assert.deepEqual(A.lireResume(''), { lufs: null, lra: null });
});

test('base: audioConnu ignore les échecs, les autres versions et les ids invalides', () => {
  const d = new DatabaseSync(':memory:');
  A.schemaAudio(d);
  A.schemaAudio(d); // idempotent
  const ins = d.prepare('INSERT INTO track_audio (video_id, v, gain, energy, at, err) VALUES (?, ?, ?, ?, ?, ?)');
  ins.run('AAAAAAAAAAA', A.ANALYSE_VERSION, -3, 0.5, 1, 0);
  ins.run('BBBBBBBBBBB', A.ANALYSE_VERSION, null, null, 1, 1);
  ins.run('CCCCCCCCCCC', A.ANALYSE_VERSION + 99, -2, 0.4, 1, 0);
  const m = A.audioConnu(d, ['AAAAAAAAAAA', 'BBBBBBBBBBB', 'CCCCCCCCCCC', 'pas-un-id', "x' OR 1=1"]);
  assert.deepEqual(Array.from(m.keys()), ['AAAAAAAAAAA']);
  assert.equal(m.get('AAAAAAAAAAA').gain, -3);
  assert.equal(A.audioConnu(d, []).size, 0);
});

test('fichierLocal: m4a validé (.ok), sinon segment HLS non vide, sinon rien', () => {
  const dir = mkdtempSync(join(tmpdir(), 'analyse-local-'));
  try {
    mkdirSync(join(dir, 'musique')); mkdirSync(join(dir, 'hls'));
    writeFileSync(join(dir, 'musique', 'AAAAAAAAAAA.m4a'), 'x');
    assert.equal(A.fichierLocal(dir, 'AAAAAAAAAAA'), null, 'm4a sans .ok = téléchargement en cours');
    writeFileSync(join(dir, 'musique', 'AAAAAAAAAAA.ok'), '');
    assert.equal(A.fichierLocal(dir, 'AAAAAAAAAAA'), join(dir, 'musique', 'AAAAAAAAAAA.m4a'));
    writeFileSync(join(dir, 'hls', 'BBBBBBBBBBB.ts'), Buffer.alloc(10));
    assert.equal(A.fichierLocal(dir, 'BBBBBBBBBBB'), null, 'segment trop petit');
    writeFileSync(join(dir, 'hls', 'BBBBBBBBBBB.ts'), Buffer.alloc(5000));
    assert.equal(A.fichierLocal(dir, 'BBBBBBBBBBB'), join(dir, 'hls', 'BBBBBBBBBBB.ts'));
    assert.equal(A.fichierLocal(dir, '../../etc/x'), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('analyserFichier: ffmpeg réel, LUFS + silences + tempo + gain cohérents', { skip: !ffmpegOk && 'ffmpeg absent' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'analyse-ff-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = join(dir, 'clics.wav');
  writeFileSync(f, wav(clics({ bpm: 120, duree: 32, silenceDebut: 2, silenceFin: 3, amp: 0.9 })));
  const r = await A.analyserFichier(f, { ffmpeg: FFMPEG });
  assert.ok(typeof r.lufs === 'number' && r.lufs > -30 && r.lufs < 0, 'lufs ' + r.lufs);
  assert.equal(r.gain, A.gainPour(r.lufs));
  assert.ok(r.intro <= 2 && r.intro > 1.6, 'intro ' + r.intro);
  assert.ok(r.outro >= 29 && r.outro < 29.7, 'outro ' + r.outro);
  assert.ok(Math.abs(r.bpm - 120) < 4, 'bpm ' + r.bpm);
  assert.ok(r.energy >= 0 && r.energy <= 1);
  // Même fichier 12 dB plus bas : LUFS ~12 plus bas, gain nul ou plus faible, mêmes silences.
  const f2 = join(dir, 'bas.wav');
  writeFileSync(f2, wav(clics({ bpm: 120, duree: 32, silenceDebut: 2, silenceFin: 3, amp: 0.9 / 4 })));
  const r2 = await A.analyserFichier(f2, { ffmpeg: FFMPEG });
  assert.ok(Math.abs((r.lufs - r2.lufs) - 12) < 1.5, 'écart LUFS ' + (r.lufs - r2.lufs));
  assert.ok(r2.gain >= r.gain);
});

test('analyserFichier: fichier muet ou illisible rejeté', { skip: !ffmpegOk && 'ffmpeg absent' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'analyse-muet-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = join(dir, 'muet.wav');
  writeFileSync(f, wav(new Int16Array(RATE * 10)));
  await assert.rejects(A.analyserFichier(f, { ffmpeg: FFMPEG }), /muet/);
  const g = join(dir, 'casse.m4a');
  writeFileSync(g, 'pas de l\'audio');
  await assert.rejects(A.analyserFichier(g, { ffmpeg: FFMPEG }));
});
