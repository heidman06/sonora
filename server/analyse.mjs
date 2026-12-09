// ============================================================
// analyse.mjs - analyse audio locale des titres déjà en cache (aucun réseau)
//   volume perçu (LUFS, via ffmpeg ebur128), silences de début/fin, tempo,
//   densité d'attaques, brillance → score d'énergie 0..1.
//   Seuls les fichiers déjà présents (data/musique/<id>.m4a + .ok, data/hls/<id>.ts)
//   sont analysés : jamais de yt-dlp ni de téléchargement ici.
// ============================================================
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setPriority } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

export const ANALYSE_VERSION = 1;
export const CIBLE_LUFS = -10; // au-delà, le titre est baissé (jamais monté) ; bibliothèque prod très forte (−3 à −8 LUFS)
const RATE = 11025;
const N = 512;
const HOP = 128;
const VID = /^[A-Za-z0-9_-]{11}$/;

// ---------- FFT réelle (radix-2, en place) ----------
const COS = new Float64Array(N / 2);
const SIN = new Float64Array(N / 2);
for (let i = 0; i < N / 2; i++) { COS[i] = Math.cos(-2 * Math.PI * i / N); SIN[i] = Math.sin(-2 * Math.PI * i / N); }
const REV = new Uint32Array(N);
for (let i = 0, bits = Math.log2(N); i < N; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); REV[i] = r; }
const HANN = new Float64Array(N);
for (let i = 0; i < N; i++) HANN[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));

function fft(re, im) {
  for (let i = 0; i < N; i++) { const j = REV[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let size = 2; size <= N; size <<= 1) {
    const half = size >> 1, pas = N / size;
    for (let i = 0; i < N; i += size) {
      for (let k = 0; k < half; k++) {
        const c = COS[k * pas], s = SIN[k * pas];
        const a = i + k, b = a + half;
        const tr = re[b] * c - im[b] * s, ti = re[b] * s + im[b] * c;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
}

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const lin = (x, a, b) => clamp01((x - a) / (b - a));

/**
 * Caractéristiques depuis du PCM mono 16 bits à 11025 Hz. Pur (testable sans ffmpeg).
 * Retour : { dur, intro, outro, bpm, pulse, onsets, centroid, rmsDb }
 */
export function caracteristiques(pcm, rate = RATE) {
  const n = pcm.length;
  const dur = n / rate;
  const trames = Math.max(0, Math.floor((n - N) / HOP) + 1);
  if (trames < 20) return { dur, intro: 0, outro: dur, bpm: 0, pulse: 0, onsets: 0, centroid: 0, rmsDb: -90 };
  const fps = rate / HOP;
  const re = new Float64Array(N), im = new Float64Array(N);
  const prev = new Float64Array(N / 2);
  const flux = new Float64Array(trames);
  const rms = new Float64Array(trames);
  let sCent = 0, sPoids = 0;
  for (let f = 0; f < trames; f++) {
    const o = f * HOP;
    let e = 0;
    for (let i = 0; i < N; i++) { const v = pcm[o + i] / 32768; e += v * v; re[i] = v * HANN[i]; im[i] = 0; }
    rms[f] = Math.sqrt(e / N);
    fft(re, im);
    let fl = 0, mag = 0, cent = 0;
    for (let k = 1; k < N / 2; k++) {
      const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      const lm = Math.log1p(100 * m);
      const d = lm - prev[k];
      if (d > 0) fl += d;
      prev[k] = lm;
      mag += m; cent += m * k * rate / N;
    }
    flux[f] = fl;
    if (mag > 1e-6 && rms[f] > 0.003) { sCent += cent; sPoids += mag; }
  }
  // Silences : enveloppe lissée ~0,2 s, seuil -48 dBFS.
  const seuil = Math.pow(10, -48 / 20);
  const lis = Math.max(1, Math.round(0.2 * fps));
  const fort = (f) => { let s = 0, c = 0; for (let i = Math.max(0, f - lis); i <= Math.min(trames - 1, f + lis); i++) { s += rms[i]; c++; } return s / c > seuil; };
  let premier = 0; while (premier < trames && !fort(premier)) premier++;
  let dernier = trames - 1; while (dernier > premier && !fort(dernier)) dernier--;
  const intro = premier >= trames ? 0 : Math.max(0, premier / fps - 0.05);
  const outro = premier >= trames ? dur : Math.min(dur, (dernier * HOP + N) / rate + 0.3);
  // Niveau moyen des passages non silencieux.
  let sE = 0, cE = 0;
  for (let f = premier; f <= dernier && f < trames; f++) { if (rms[f] > seuil) { sE += rms[f] * rms[f]; cE++; } }
  const rmsDb = cE ? 10 * Math.log10(sE / cE) : -90;
  // Enveloppe d'attaques : flux moins sa moyenne locale (~1 s), redressé.
  const env = new Float64Array(trames);
  const w = Math.round(fps * 0.5);
  let somme = 0;
  for (let i = 0; i < Math.min(trames, w); i++) somme += flux[i];
  for (let f = 0; f < trames; f++) {
    const a = f - w - 1, b = f + w;
    if (b < trames) somme += flux[b];
    if (a >= 0) somme -= flux[a];
    const lo = Math.max(0, f - w), hi = Math.min(trames - 1, f + w);
    env[f] = Math.max(0, flux[f] - somme / (hi - lo + 1));
  }
  // Densité d'attaques : pics locaux au-dessus de la moyenne + 1 écart-type.
  let moy = 0; for (let f = 0; f < trames; f++) moy += env[f]; moy /= trames;
  let va = 0; for (let f = 0; f < trames; f++) va += (env[f] - moy) * (env[f] - moy); const et = Math.sqrt(va / trames);
  let pics = 0, dernierPic = -1e9;
  const ecart = Math.round(fps * 0.1);
  for (let f = 1; f < trames - 1; f++) {
    if (env[f] > moy + et && env[f] >= env[f - 1] && env[f] > env[f + 1] && f - dernierPic >= ecart) { pics++; dernierPic = f; }
  }
  const actif = Math.max(1, (dernier - premier + 1) / fps);
  const onsets = pics / actif;
  // Tempo : autocorrélation de l'enveloppe, a priori log-gaussien centré sur 120 BPM.
  const lagMin = Math.floor(fps * 60 / 190), lagMax = Math.ceil(fps * 60 / 60);
  let ac0 = 0; for (let f = 0; f < trames; f++) ac0 += env[f] * env[f];
  let meilleur = 0, lagBest = 0, brutBest = 0;
  for (let lag = lagMin; lag <= lagMax && lag < trames; lag++) {
    let s = 0;
    for (let f = 0; f + lag < trames; f++) s += env[f] * env[f + lag];
    const bpm = 60 * fps / lag;
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
    if (s * prior > meilleur) { meilleur = s * prior; lagBest = lag; brutBest = s; }
  }
  let bpm = 0;
  if (lagBest > 0) {
    // Interpolation parabolique autour du pic pour un BPM moins quantifié.
    const ac = (lag) => { let s = 0; for (let f = 0; f + lag < trames; f++) s += env[f] * env[f + lag]; return s; };
    const y0 = ac(lagBest - 1), y1 = brutBest, y2 = ac(lagBest + 1);
    const den = y0 - 2 * y1 + y2;
    const dl = den !== 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (y0 - y2) / den)) : 0;
    bpm = 60 * fps / (lagBest + dl);
  }
  const pulse = ac0 > 0 ? clamp01(brutBest / ac0) : 0;
  const centroid = sPoids > 0 ? sCent / sPoids : 0;
  return { dur, intro, outro, bpm: Math.round(bpm * 10) / 10, pulse: Math.round(pulse * 1000) / 1000, onsets: Math.round(onsets * 100) / 100, centroid: Math.round(centroid), rmsDb: Math.round(rmsDb * 10) / 10 };
}

/**
 * Énergie perçue 0..1 (heuristique calibrée sur la bibliothèque de prod) :
 * attaques/s, tempo, brillance, densité (LRA faible = mix compact), niveau.
 */
export function energie({ onsets, bpm, centroid, lra, lufs, pulse }) {
  const fOn = lin(onsets || 0, 1.2, 4.2);
  const fBpm = bpm ? lin(bpm, 75, 150) : 0.4;
  const fCent = lin(centroid || 0, 900, 2300);
  const fLra = lra === null || lra === undefined ? 0.5 : 1 - lin(lra, 4, 14);
  const fLoud = lufs === null || lufs === undefined ? 0.5 : lin(lufs, -20, -7);
  const fPulse = lin(pulse || 0, 0.05, 0.35);
  const e = 0.28 * fOn + 0.17 * fBpm + 0.2 * fCent + 0.12 * fLra + 0.13 * fLoud + 0.1 * fPulse;
  return Math.round(clamp01(e) * 1000) / 1000;
}

/** Gain (dB, ≤ 0) pour ramener un titre trop fort vers la cible. Jamais d'amplification. */
export function gainPour(lufs) {
  if (typeof lufs !== 'number' || !Number.isFinite(lufs)) return 0;
  const g = CIBLE_LUFS - lufs;
  return g < -0.5 ? Math.max(-14, Math.round(g * 10) / 10) : 0;
}

/** Résumé ebur128 de ffmpeg (stderr) → { lufs, lra } ou nulls. */
export function lireResume(stderr) {
  const txt = String(stderr || '');
  const i = txt.lastIndexOf('Summary:');
  const bloc = i >= 0 ? txt.slice(i) : txt;
  const mI = /I:\s+(-?[\d.]+|-inf)\s+LUFS/.exec(bloc);
  const mL = /LRA:\s+(-?[\d.]+)\s+LU/.exec(bloc);
  const lufs = mI && mI[1] !== '-inf' ? Number(mI[1]) : null;
  const lra = mL ? Number(mL[1]) : null;
  return { lufs: Number.isFinite(lufs) && lufs > -70 ? lufs : null, lra: Number.isFinite(lra) ? lra : null };
}

/** Analyse complète d'un fichier local. Rejette si ffmpeg échoue ou si le fichier est muet. */
export function analyserFichier(fichier, opts = {}) {
  const ffmpeg = opts.ffmpeg || process.env.FFMPEG_PATH || 'ffmpeg';
  const ms = opts.timeoutMs || 90000;
  return new Promise((resolve, reject) => {
    const ff = spawn(ffmpeg, ['-hide_banner', '-nostats', '-loglevel', 'info', '-i', fichier, '-vn',
      '-filter_complex', '[0:a:0]ebur128=framelog=quiet,aresample=' + RATE + ',aformat=sample_fmts=s16:channel_layouts=mono[o]',
      '-map', '[o]', '-f', 's16le', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] });
    try { setPriority(ff.pid, 15); } catch (e) { /* plate-forme sans nice */ }
    const morceaux = [];
    let taille = 0, err = '';
    const max = RATE * 2 * 60 * 20; // 20 min
    ff.stdout.on('data', (c) => { if (taille < max) { morceaux.push(c); taille += c.length; } });
    ff.stderr.on('data', (c) => { err += c; if (err.length > 200000) err = err.slice(-50000); });
    const minuteur = setTimeout(() => { try { ff.kill('SIGKILL'); } catch (e) {} }, ms);
    ff.on('error', (e) => { clearTimeout(minuteur); reject(e); });
    ff.on('close', (code) => {
      clearTimeout(minuteur);
      if (code !== 0) { reject(new Error('ffmpeg ' + code)); return; }
      const buf = Buffer.concat(morceaux, taille);
      const pcm = new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2));
      const { lufs, lra } = lireResume(err);
      if (pcm.length < RATE * 5 || lufs === null) { reject(new Error('muet')); return; }
      // Calcul (FFT sur tout le titre, ~0,2-0,7 s) hors du fil principal : le serveur reste réactif.
      const calcul = opts.isoler === false ? Promise.resolve(caracteristiques(pcm, RATE)) : caracteristiquesIsolees(pcm, RATE);
      calcul.then((c) => {
        if (c.dur < 5) { reject(new Error('muet')); return; }
        resolve(Object.assign({}, c, { lufs, lra, energy: energie(Object.assign({}, c, { lufs, lra })), gain: gainPour(lufs) }));
      }, reject);
    });
  });
}

/**
 * caracteristiques() dans un thread séparé (même module). Repli dans le fil principal si le
 * thread ne peut pas démarrer, échoue ou dépasse 60 s : l'analyse aboutit toujours.
 */
export function caracteristiquesIsolees(pcm, rate = RATE) {
  return new Promise((resolve) => {
    let fini = false;
    const repli = () => { if (fini) return; fini = true; try { resolve(caracteristiques(pcm, rate)); } catch (e) { resolve({ dur: pcm.length / rate, intro: 0, outro: pcm.length / rate, bpm: 0, pulse: 0, onsets: 0, centroid: 0, rmsDb: -90 }); } };
    let w;
    try {
      w = new Worker(new URL(import.meta.url), { workerData: { sonoraCaracteristiques: true, rate, pcm } });
    } catch (e) { repli(); return; }
    const minuteur = setTimeout(() => { try { w.terminate(); } catch (e) {} repli(); }, 60000);
    w.once('message', (c) => { if (fini) return; fini = true; clearTimeout(minuteur); resolve(c); try { w.terminate(); } catch (e) {} });
    w.once('error', () => { clearTimeout(minuteur); repli(); });
    w.once('exit', () => { clearTimeout(minuteur); repli(); });
  });
}
if (!isMainThread && workerData && workerData.sonoraCaracteristiques) {
  parentPort.postMessage(caracteristiques(workerData.pcm, workerData.rate));
}

// ---------- base + file d'analyse ----------
let schemaPret = new WeakSet();
export function schemaAudio(d) {
  if (schemaPret.has(d)) return;
  d.exec('CREATE TABLE IF NOT EXISTS track_audio (video_id TEXT PRIMARY KEY, v INTEGER NOT NULL, lufs REAL, lra REAL, gain REAL, intro REAL, outro REAL, dur REAL, bpm REAL, pulse REAL, onsets REAL, centroid REAL, energy REAL, at INTEGER NOT NULL, err INTEGER DEFAULT 0)');
  schemaPret.add(d);
}

/** Lignes d'analyse connues pour ces ids (Map id → ligne). */
export function audioConnu(d, ids) {
  schemaAudio(d);
  const out = new Map();
  const liste = Array.from(new Set((ids || []).filter((x) => VID.test(x))));
  for (let i = 0; i < liste.length; i += 200) {
    const part = liste.slice(i, i + 200);
    const rows = d.prepare('SELECT * FROM track_audio WHERE v = ? AND err = 0 AND video_id IN (' + part.map(() => '?').join(',') + ')').all(ANALYSE_VERSION, ...part);
    for (const r of rows) out.set(r.video_id, r);
  }
  return out;
}

/** Fichier audio local exploitable pour un id (m4a validé, sinon segment HLS non muet). */
export function fichierLocal(dataDir, id) {
  if (!VID.test(id)) return null;
  const mus = join(dataDir, 'musique');
  try {
    if (existsSync(join(mus, id + '.ok'))) {
      for (const ext of ['.m4a', '.webm', '.opus']) { const f = join(mus, id + ext); if (existsSync(f)) return f; }
    }
  } catch (e) {}
  const ts = join(dataDir, 'hls', id + '.ts');
  try { if (statSync(ts).size > 1000) return ts; } catch (e) {}
  return null;
}

const etat = { actif: false, file: [], vus: new Set(), timer: null, dataDir: '', ouvrir: null, ffmpeg: '', analyses: 0, echecs: 0, dernierScan: 0 };

/** Demande prioritaire (titres à venir) : analysés avant le rattrapage. */
export function demanderAnalyse(ids) {
  for (const id of (ids || []).slice(0, 30).reverse()) {
    if (!VID.test(id)) continue;
    const i = etat.file.indexOf(id);
    if (i >= 0) etat.file.splice(i, 1);
    etat.file.unshift(id);
  }
  if (etat.file.length > 3000) etat.file.length = 3000;
  void pomper();
}

function enregistrer(d, id, r, err) {
  schemaAudio(d);
  if (err) {
    d.prepare('INSERT INTO track_audio (video_id, v, at, err) VALUES (?, ?, ?, 1) ON CONFLICT(video_id) DO UPDATE SET v = excluded.v, at = excluded.at, err = 1').run(id, ANALYSE_VERSION, Date.now());
    return;
  }
  d.prepare('INSERT INTO track_audio (video_id, v, lufs, lra, gain, intro, outro, dur, bpm, pulse, onsets, centroid, energy, at, err) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0) ON CONFLICT(video_id) DO UPDATE SET v = excluded.v, lufs = excluded.lufs, lra = excluded.lra, gain = excluded.gain, intro = excluded.intro, outro = excluded.outro, dur = excluded.dur, bpm = excluded.bpm, pulse = excluded.pulse, onsets = excluded.onsets, centroid = excluded.centroid, energy = excluded.energy, at = excluded.at, err = 0')
    .run(id, ANALYSE_VERSION, r.lufs, r.lra, r.gain, Math.round(r.intro * 100) / 100, Math.round(r.outro * 100) / 100, Math.round(r.dur * 100) / 100, r.bpm, r.pulse, r.onsets, r.centroid, r.energy, Date.now());
}

async function pomper() {
  if (etat.actif || !etat.ouvrir) return;
  etat.actif = true;
  try {
    while (etat.file.length) {
      const id = etat.file.shift();
      const d = etat.ouvrir();
      schemaAudio(d);
      const deja = d.prepare('SELECT v, err, at FROM track_audio WHERE video_id = ?').get(id);
      // Échec récent : on ne réessaie qu'après 1 jour (fichier peut-être complété depuis).
      if (deja && deja.v === ANALYSE_VERSION && (!deja.err || Date.now() - deja.at < 86400000)) continue;
      const f = fichierLocal(etat.dataDir, id);
      if (!f) continue;
      try {
        const r = await analyserFichier(f, { ffmpeg: etat.ffmpeg });
        enregistrer(d, id, r, false);
        etat.analyses++;
      } catch (e) {
        enregistrer(d, id, null, true);
        etat.echecs++;
      }
      await new Promise((r) => setTimeout(r, 250)); // laisse respirer le serveur
    }
  } finally {
    etat.actif = false;
  }
}

/** Rattrapage : tous les fichiers locaux pas encore analysés, les plus récents d'abord. */
export function scannerCache() {
  if (!etat.dataDir || !etat.ouvrir) return 0;
  etat.dernierScan = Date.now();
  const d = etat.ouvrir();
  schemaAudio(d);
  const connus = new Set(d.prepare('SELECT video_id FROM track_audio WHERE v = ?').all(ANALYSE_VERSION).map((r) => r.video_id));
  const cand = [];
  const ajouter = (dir, test) => {
    try {
      for (const n of readdirSync(dir)) {
        const m = test(n);
        if (!m || connus.has(m)) continue;
        try { cand.push({ id: m, t: statSync(join(dir, n)).mtimeMs }); } catch (e) {}
      }
    } catch (e) {}
  };
  ajouter(join(etat.dataDir, 'musique'), (n) => { const m = /^([A-Za-z0-9_-]{11})\.ok$/.exec(n); return m ? m[1] : null; });
  ajouter(join(etat.dataDir, 'hls'), (n) => { const m = /^([A-Za-z0-9_-]{11})\.ts$/.exec(n); return m ? m[1] : null; });
  cand.sort((a, b) => b.t - a.t);
  let ajoutes = 0;
  for (const c of cand) { if (!etat.file.includes(c.id)) { etat.file.push(c.id); ajoutes++; } }
  void pomper();
  return ajoutes;
}

/** Démarre l'analyse en tâche de fond (une fois par processus). Désactivable : SONORA_ANALYSE=0. */
export function demarrerAnalyse({ dataDir, ouvrir, ffmpeg }) {
  if (process.env.SONORA_ANALYSE === '0') return false;
  if (etat.timer) return true;
  etat.dataDir = dataDir;
  etat.ouvrir = ouvrir;
  etat.ffmpeg = ffmpeg || process.env.FFMPEG_PATH || 'ffmpeg';
  const premier = setTimeout(() => { try { scannerCache(); } catch (e) {} }, 15000);
  try { premier.unref(); } catch (e) {}
  etat.timer = setInterval(() => { try { scannerCache(); } catch (e) {} }, 60000);
  try { etat.timer.unref(); } catch (e) {}
  return true;
}

export function etatAnalyse() {
  return { actif: etat.actif, enFile: etat.file.length, analyses: etat.analyses, echecs: etat.echecs, dernierScan: etat.dernierScan };
}

/** Attend (au plus `ms`) qu'un id en file soit analysé. Pour la génération HLS à la demande. */
export async function attendreAnalyse(d, id, ms) {
  const fin = Date.now() + ms;
  for (;;) {
    const r = audioConnu(d, [id]).get(id);
    if (r) return r;
    if (Date.now() >= fin) return null;
    await new Promise((res) => setTimeout(res, 300));
  }
}
