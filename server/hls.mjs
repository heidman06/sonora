// Sonora - HLS queue for background playback on iOS.
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, statSync, unlinkSync, renameSync, utimesSync } from 'node:fs';
import { ouvrirBase } from './musique.mjs';
import { dureesConnues } from './durees.mjs';
import { urlPleineCachee } from './resolve-url.mjs';
import { join, dirname } from 'node:path';
import { spawn } from 'node:child_process';

const TS_CACHE_MAX = Number(process.env.SONORA_TS_CACHE_MAX_BYTES || 2 * 1024 * 1024 * 1024);
const enCours = new Map();
let dernierElagage = 0;
const VID = /^[A-Za-z0-9_-]{11}$/;

function dossierTs(dataDir) {
  const d = join(dataDir, 'hls');
  mkdirSync(d, { recursive: true });
  return d;
}

function elaguer(d) {
  if (Date.now() - dernierElagage < 5 * 60 * 1000) return;
  dernierElagage = Date.now();
  try {
    const infos = [];
    let total = 0;
    for (const n of readdirSync(d)) {
      if (!n.endsWith('.ts')) continue;
      const st = statSync(join(d, n));
      total += st.size;
      infos.push({ n, t: st.mtimeMs, s: st.size });
    }
    if (total <= TS_CACHE_MAX) return;
    infos.sort((a, b) => a.t - b.t);
    for (const f of infos) {
      if (total <= TS_CACHE_MAX * 0.85) break;
      try { unlinkSync(join(d, f.n)); total -= f.s; } catch (e) {}
    }
  } catch (e) {}
}

// enCours : id → Promise<string|null> (chemin du .ts complet, ou null si la génération a échoué).
// Une seule forme de valeur : une requête concurrente attend le fichier, jamais un booléen.
function tsPret(d, id) {
  const dest = join(d, id + '.ts');
  try { if (statSync(dest).size > 1000) return dest; } catch (e) {}
  return null;
}

function sourceAudio(id, port, local) {
  const directe = local ? '' : ((urlPleineCachee(id) || {}).url || '');
  return directe || ('http://127.0.0.1:' + port + '/musique/dl/' + id);
}

// Un seul ffmpeg par titre. Avec `res`, le client reçoit le .ts dès les premiers octets
// (démarrage rapide) pendant que le fichier s'écrit en cache pour les lectures suivantes.
function produire(id, d, port, ffmpeg, opts) {
  const res = (opts && opts.res) || null;
  const dest = join(d, id + '.ts');
  const tmp = dest + '.part';
  let envoye = false;
  const fichier = new Promise((resolve) => {
    const ff = spawn(ffmpeg, ['-y', '-loglevel', 'error', '-probesize', '32768', '-analyzeduration', '0', '-i', sourceAudio(id, port, opts && opts.local), '-vn', '-c:a', 'copy', '-f', 'mpegts', 'pipe:1'], { stdio: ['ignore', 'pipe', 'ignore'] });
    const disque = createWriteStream(tmp);
    disque.on('error', () => {});
    const minuteur = setTimeout(() => { try { ff.kill('SIGKILL'); } catch (e) {} }, 120000);
    let octets = 0, fini = false, clientParti = !res;
    if (res) res.on('close', () => { clientParti = true; });
    const finir = (ok) => {
      if (fini) return;
      fini = true;
      clearTimeout(minuteur);
      if (envoye && !clientParti && !res.writableEnded) { try { res.end(); } catch (e) {} }
      // On ne rend la main qu'une fois le fichier renommé : les requêtes en attente le trouvent.
      disque.end(() => {
        let f = null;
        try {
          if (ok && statSync(tmp).size > 1000) { renameSync(tmp, dest); elaguer(d); f = dest; silences.delete(id); }
          else unlinkSync(tmp);
        } catch (e) {}
        resolve(f);
      });
    };
    ff.stdout.on('data', (c) => {
      octets += c.length;
      if (!clientParti) {
        if (!envoye) {
          try { res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Cache-Control': 'public, max-age=86400' }); envoye = true; } catch (e) { clientParti = true; }
        }
        if (envoye && !res.writableEnded) { try { res.write(c); } catch (e) { clientParti = true; } }
      }
      if (!disque.writableEnded) disque.write(c);
    });
    ff.on('close', (code) => finir(code === 0 && octets > 1000));
    ff.on('error', () => finir(false));
  });
  const suivi = fichier.finally(() => { if (enCours.get(id) === suivi) enCours.delete(id); });
  enCours.set(id, suivi);
  return { fichier: suivi, envoye: () => envoye };
}

// Titres servis en silence récemment (id → horodatage) : l'app iOS les saute au lieu
// de faire défiler un titre muet. Effacé dès qu'une génération réussit.
const silences = new Map();
const SILENCE_TTL = 10 * 60 * 1000;

function genererSilence(id, d, ffmpeg, duree) {
  // Separate name + short TTL: a transient failure must not silence a track forever.
  const dest = join(d, id + '.silence.ts');
  if (existsSync(dest)) {
    const st = statSync(dest);
    if (st.size > 1000 && Date.now() - st.mtimeMs < 60 * 1000) return Promise.resolve(dest);
    try { unlinkSync(dest); } catch (e) {}
  }
  const tmp = dest + '.part';
  return new Promise((resolve, reject) => {
    const ff = spawn(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-t', String(duree), '-c:a', 'aac', '-b:a', '48k', '-f', 'mpegts', tmp], { stdio: 'ignore' });
    const minuteur = setTimeout(() => { try { ff.kill('SIGKILL'); } catch (e) {} }, 30000);
    ff.on('close', (code) => {
      clearTimeout(minuteur);
      try {
        if (code === 0 && statSync(tmp).size > 1000) { renameSync(tmp, dest); resolve(dest); }
        else { try { unlinkSync(tmp); } catch (e) {} reject(new Error('silence')); }
      } catch (e) { reject(e); }
    });
    ff.on('error', (e) => { clearTimeout(minuteur); reject(e); });
  });
}

function servirFichier(req, res, fichier) {
  if (res.destroyed || res.writableEnded || res.headersSent) return;
  const taille = statSync(fichier).size;
  try { utimesSync(fichier, new Date(), new Date()); } catch (e) {} // keep eviction LRU honest
  const portee = req.headers.range;
  if (portee && /^bytes=\d*-\d*$/.test(portee)) {
    const [a, b] = portee.replace('bytes=', '').split('-');
    const debut = a ? parseInt(a, 10) : Math.max(0, taille - (parseInt(b, 10) || 0));
    const fin = b ? Math.min(parseInt(b, 10), taille - 1) : taille - 1;
    if (!Number.isFinite(debut) || !Number.isFinite(fin) || debut < 0 || fin < debut || debut >= taille) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + taille }).end();
      return;
    }
    res.writeHead(206, { 'Content-Type': 'video/mp2t', 'Content-Range': 'bytes ' + debut + '-' + fin + '/' + taille, 'Content-Length': fin - debut + 1, 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=86400' });
    createReadStream(fichier, { start: debut, end: fin }).pipe(res);
    return;
  }
  res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': taille, 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=86400' });
  createReadStream(fichier).pipe(res);
}

async function servirSegment(req, res, id, d, port, ffmpeg, duree) {
  // 1. Déjà en cache.
  let f = tsPret(d, id);
  if (f) { servirFichier(req, res, f); return; }
  // Silence servi il y a moins d'une minute : AVPlayer relit le segment par plages,
  // on ne relance pas yt-dlp à chaque requête.
  const t = silences.get(id);
  if (t && Date.now() - t < 60 * 1000) {
    try { servirFichier(req, res, await genererSilence(id, d, ffmpeg, duree)); return; } catch (e) {}
  }
  // 2. Génération déjà en cours (iOS ouvre souvent une 2e requête sur le même segment) :
  //    on attend le fichier complet. Avant, cette requête recevait du silence.
  if (enCours.has(id)) {
    f = await enCours.get(id);
    if (f) { servirFichier(req, res, f); return; }
  } else {
    // 3. Génération progressive : l'audio part dès les premiers octets.
    const r = produire(id, d, port, ffmpeg, { res });
    f = await r.fichier;
    if (r.envoye()) return;
    if (f) { servirFichier(req, res, f); return; }
  }
  if (res.destroyed || res.headersSent) return;
  // 4. Second essai par la route audio locale (cache m4a / yt-dlp) : l'URL directe du
  //    résolveur a pu expirer, ou l'audio était encore en cours de téléchargement.
  await new Promise((r) => setTimeout(r, 1500));
  f = tsPret(d, id) || await (enCours.get(id) || produire(id, d, port, ffmpeg, { local: true }).fichier);
  if (f) { servirFichier(req, res, f); return; }
  if (res.destroyed || res.headersSent) return;
  // 5. Titre vraiment indisponible : silence de la durée annoncée pour que la file iOS
  //    garde ses repères ; l'app le voit via /musique/hls/etat/<id> et passe au suivant.
  try {
    const s = await genererSilence(id, d, ffmpeg, duree);
    silences.set(id, Date.now());
    servirFichier(req, res, s);
  } catch (e2) {
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' }).end('segment indisponible');
  }
}

export async function handleHls(req, res, path, url, opts) {
  if (!path.startsWith('/musique/hls/')) return false;
  const port = opts && opts.port;
  const dataDir = opts && opts.dataDir;
  const ffmpeg = (opts && opts.ffmpeg) || 'ffmpeg';
  if (!port || !dataDir) { res.writeHead(500).end('hls config'); return true; }
  const rel = path.slice('/musique/hls/'.length);

  if (rel === 'index.m3u8') {
    const ids = String(url.searchParams.get('ids') || '').split(',').filter((x) => VID.test(x)).slice(0, 60);
    if (!ids.length) { res.writeHead(400, { 'Content-Type': 'text/plain' }).end('ids'); return true; }
    const dursBrutes = String(url.searchParams.get('durs') || '').split(',');
    // Server-side real durations win over client estimates (track_meta cache).
    let connus = new Map();
    try { connus = dureesConnues(ouvrirBase(), ids); } catch (e) {}
    const durs = ids.map((x, i) => {
      const reel = connus.get(x);
      if (reel && reel >= 5) return Math.min(3600, Math.round(reel));
      const n = Number(dursBrutes[i]);
      return Number.isFinite(n) && n >= 5 ? Math.min(3600, Math.round(n)) : 240;
    });
    const cible = Math.max.apply(null, durs);
    const lignes = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:' + cible, '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD'];
    ids.forEach((id, i) => { lignes.push('#EXTINF:' + durs[i] + '.000,'); lignes.push('/musique/hls/seg/' + id + '.ts?d=' + durs[i]); });
    lignes.push('#EXT-X-ENDLIST');
    res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(lignes.join('\n') + '\n');
    return true;
  }

  const m = /^seg\/([A-Za-z0-9_-]{11})\.ts$/.exec(rel);
  if (m) {
    const n = Number(url.searchParams.get('d'));
    const duree = Number.isFinite(n) && n >= 5 ? Math.min(3600, Math.round(n)) : 240;
    try {
      await servirSegment(req, res, m[1], dossierTs(dataDir), port, ffmpeg, duree);
    } catch (e) {
      if (!res.headersSent) { try { res.writeHead(502, { 'Content-Type': 'text/plain' }).end('segment indisponible'); } catch (e2) {} }
    }
    return true;
  }

  // État d'un segment pour l'app : { pret, silence }. Attend (20 s max) une génération en cours.
  const e = /^etat\/([A-Za-z0-9_-]{11})$/.exec(rel);
  if (e) {
    const id = e[1];
    const d = dossierTs(dataDir);
    if (enCours.has(id)) await Promise.race([enCours.get(id), new Promise((r) => setTimeout(r, 20000))]);
    const pret = !!tsPret(d, id);
    const t = silences.get(id);
    const silence = !pret && !!t && Date.now() - t < SILENCE_TTL;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ pret, silence, enCours: enCours.has(id) }));
    return true;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' }).end('hls');
  return true;
}
