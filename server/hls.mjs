// Sonora - HLS queue for background playback on iOS.
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, statSync, unlinkSync, renameSync, utimesSync } from 'node:fs';
import { ouvrirBase } from './musique.mjs';
import { dureesConnues } from './durees.mjs';
import { urlPleineCachee } from './resolve-url.mjs';
import { audioConnu, fichierLocal, demanderAnalyse, attendreAnalyse } from './analyse.mjs';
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

// ---------- variantes : volume égal (+ silences de début/fin coupés) ----------
// v=n : analyse connue à la création de la playlist → gain + coupe ; EXTINF = durée coupée.
// v=a : inconnue à ce moment → gain seul si l'analyse arrive à temps (durée inchangée), sinon brut.
// Le choix est porté par l'URL du segment : toutes les requêtes (plages) d'une même file
// reçoivent les mêmes octets.
const COUPE_DEBUT = 0.4;
const COUPE_FIN = 0.8;
export function planVariante(a) {
  if (!a) return null;
  const dur = Number(a.dur) || 0;
  if (dur < 20) return null;
  const debut = Number(a.intro) >= COUPE_DEBUT ? Math.round(Number(a.intro) * 1000) / 1000 : 0;
  const finBrute = Number(a.outro) > 0 ? Math.min(dur, Number(a.outro)) : dur;
  const fin = dur - finBrute >= COUPE_FIN ? Math.round(finBrute * 1000) / 1000 : 0;
  const gain = Number(a.gain) < -0.5 ? Number(a.gain) : 0;
  const longueur = (fin || dur) - debut;
  if (longueur < 15) return null;
  if (!gain && !debut && !fin) return null;
  return { gain, debut, fin, longueur: Math.round(longueur * 1000) / 1000 };
}
function argsVariante(plan, gainSeul) {
  const entree = [];
  const filtres = [];
  const sortie = [];
  if (!gainSeul && plan.debut) entree.push('-ss', String(plan.debut));
  if (!gainSeul && plan.fin) sortie.push('-t', String(plan.longueur));
  if (plan.gain) filtres.push('volume=' + plan.gain + 'dB');
  if (!gainSeul && plan.debut) filtres.push('afade=t=in:d=0.02');
  if (!gainSeul && plan.fin) filtres.push('afade=t=out:st=' + Math.max(0, plan.longueur - 0.05).toFixed(3) + ':d=0.05');
  return { entree, sortie: (filtres.length ? ['-af', filtres.join(',')] : []).concat(sortie, ['-c:a', 'aac', '-b:a', '192k']) };
}
const brutsFiges = new Map(); // id → horodatage : v=a déjà servi brut (même octets pour la suite de la file)
const FIGE_MS = 6 * 3600 * 1000;
const playlists = new Map(); // requête m3u8 → { at, txt } : réponses identiques pour le lecteur et l'app
const PLAYLIST_TTL = 10 * 60 * 1000;

// Un seul ffmpeg par titre. Avec `res`, le client reçoit le .ts dès les premiers octets
// (démarrage rapide) pendant que le fichier s'écrit en cache pour les lectures suivantes.
function produire(id, d, port, ffmpeg, opts) {
  const res = (opts && opts.res) || null;
  const v = (opts && opts.variante) || null;
  const cle = id + (v ? v.suffixe : '');
  const dest = join(d, cle + '.ts');
  const tmp = dest + '.part';
  let envoye = false;
  const fichier = new Promise((resolve) => {
    const src = (v && v.source) || sourceAudio(id, port, opts && opts.local);
    const args = v
      ? ['-y', '-loglevel', 'error'].concat(v.entree, ['-i', src, '-vn'], v.sortie, ['-f', 'mpegts', 'pipe:1'])
      : ['-y', '-loglevel', 'error', '-probesize', '32768', '-analyzeduration', '0', '-i', src, '-vn', '-c:a', 'copy', '-f', 'mpegts', 'pipe:1'];
    const ff = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'ignore'] });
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
          if (ok && statSync(tmp).size > 1000) { renameSync(tmp, dest); elaguer(d); f = dest; if (!v) silences.delete(id); }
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
  const suivi = fichier.finally(() => { if (enCours.get(cle) === suivi) enCours.delete(cle); });
  enCours.set(cle, suivi);
  return { fichier: suivi, envoye: () => envoye };
}
function enCoursPour(id) { return enCours.get(id) || enCours.get(id + '.n') || enCours.get(id + '.a') || null; }

// Segment en variante (v=n ou v=a). null = impossible → l'appelant sert le segment brut.
async function servirVariante(req, res, id, d, port, ffmpeg, mode, duree) {
  const suffixe = '.' + mode;
  const dest = join(d, id + suffixe + '.ts');
  const base = ouvrirBase();
  let a = audioConnu(base, [id]).get(id) || null;
  // v=n annonce une durée coupée : si l'analyse ne la donne plus (refaite), on sert brut,
  // même si une ancienne variante est en cache.
  if (mode === 'n') { const p = planVariante(a); if (!p || Math.abs(p.longueur - duree) > 1.5) return false; }
  // Variante en cache, sauf si l'analyse a été refaite après sa création.
  try { const st = statSync(dest); if (st.size > 1000 && (!a || st.mtimeMs >= Number(a.at || 0))) { servirFichier(req, res, dest); return true; } } catch (e) {}
  if (enCours.has(id + suffixe)) {
    const f = await enCours.get(id + suffixe);
    if (f) { servirFichier(req, res, f); return true; }
    return false;
  }
  if (!a && mode === 'a') {
    // Analyse à la volée si l'audio est en cache local (préchargé par l'app) ou en train d'y
    // arriver ; budget court. Rien en vue : brut tout de suite (aucune attente ajoutée).
    const local = () => fichierLocal(dirname(d), id);
    if (!local() && !existsSync(join(dirname(d), 'musique', id + '.m4a.part'))) return false;
    const fin = Date.now() + 6000;
    while (!local() && Date.now() < fin) await new Promise((r) => setTimeout(r, 400));
    if (fichierLocal(dirname(d), id)) {
      demanderAnalyse([id]);
      a = await attendreAnalyse(base, id, Math.max(500, fin - Date.now()));
    }
  }
  const plan = planVariante(a);
  if (!plan) return false;
  const gainSeul = mode === 'a';
  if (gainSeul && !plan.gain) return false;
  // v=n annonce une durée coupée : si elle ne correspond plus (analyse refaite), on sert brut.
  if (!gainSeul && Math.abs(plan.longueur - duree) > 1.5) return false;
  const brut = tsPret(d, id);
  const source = fichierLocal(dirname(d), id) || brut || null;
  const { entree, sortie } = argsVariante(plan, gainSeul);
  const r = produire(id, d, port, ffmpeg, { res, variante: { suffixe, entree, sortie, source } });
  const f = await r.fichier;
  if (r.envoye()) return true;
  if (f) { servirFichier(req, res, f); return true; }
  return false;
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
    // Même requête → même playlist (le lecteur et l'app la lisent chacun) : une analyse finie
    // entre les deux ne doit pas changer les durées annoncées à l'un seulement.
    const cleM = url.search;
    const memo = playlists.get(cleM);
    if (memo && Date.now() - memo.at < PLAYLIST_TTL) {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(memo.txt);
      return true;
    }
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
    // Volume égal (norm≠0) : variante n si l'analyse est connue, a pour les titres encore inconnus
    // quand l'app indique le titre de départ (cur, servi brut pour démarrer vite).
    const norm = url.searchParams.get('norm') !== '0';
    const cur = String(url.searchParams.get('cur') || '');
    let analyses = new Map();
    if (norm) { try { analyses = audioConnu(ouvrirBase(), ids); } catch (e) {} }
    const segs = ids.map((id, i) => {
      if (!norm) return { d: durs[i], v: '' };
      const plan = planVariante(analyses.get(id));
      if (plan && Math.abs((Number(analyses.get(id).dur) || 0) - durs[i]) <= 3) return { d: plan.longueur, v: 'n' };
      if (!analyses.has(id) && VID.test(cur) && id !== cur) return { d: durs[i], v: 'a' };
      return { d: durs[i], v: '' };
    });
    const manquants = ids.filter((id) => !analyses.has(id));
    if (norm && manquants.length) { try { demanderAnalyse(manquants); } catch (e) {} }
    const cible = Math.ceil(Math.max.apply(null, segs.map((s) => s.d)));
    const lignes = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:' + cible, '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD'];
    ids.forEach((id, i) => {
      const sg = segs[i];
      const dTxt = Number.isInteger(sg.d) ? sg.d + '.000' : sg.d.toFixed(3);
      lignes.push('#EXTINF:' + dTxt + ',');
      lignes.push('/musique/hls/seg/' + id + '.ts?d=' + (Number.isInteger(sg.d) ? sg.d : sg.d.toFixed(3)) + (sg.v ? '&v=' + sg.v : ''));
    });
    lignes.push('#EXT-X-ENDLIST');
    const txt = lignes.join('\n') + '\n';
    playlists.set(cleM, { at: Date.now(), txt });
    if (playlists.size > 200) playlists.delete(playlists.keys().next().value);
    res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(txt);
    return true;
  }

  const m = /^seg\/([A-Za-z0-9_-]{11})\.ts$/.exec(rel);
  if (m) {
    const n = Number(url.searchParams.get('d'));
    const duree = Number.isFinite(n) && n >= 5 ? Math.min(3600, Math.round(n)) : 240;
    const mode = url.searchParams.get('v');
    try {
      const d = dossierTs(dataDir);
      if (mode === 'n' || mode === 'a') {
        const t = brutsFiges.get(m[1]);
        const fige = mode === 'a' && t && Date.now() - t < FIGE_MS;
        if (!fige) {
          let ok = false;
          try { ok = await servirVariante(req, res, m[1], d, port, ffmpeg, mode, Number.isFinite(n) ? n : duree); } catch (e) { ok = false; }
          if (ok || res.headersSent || res.destroyed) return true;
          if (mode === 'a') { brutsFiges.set(m[1], Date.now()); if (brutsFiges.size > 2000) brutsFiges.delete(brutsFiges.keys().next().value); }
        }
      }
      await servirSegment(req, res, m[1], d, port, ffmpeg, duree);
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
    const ec = enCoursPour(id);
    if (ec) await Promise.race([ec, new Promise((r) => setTimeout(r, 20000))]);
    const pret = !!tsPret(d, id) || !!tsPret(d, id + '.n') || !!tsPret(d, id + '.a');
    const t = silences.get(id);
    const silence = !pret && !!t && Date.now() - t < SILENCE_TTL;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ pret, silence, enCours: !!enCoursPour(id) }));
    return true;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' }).end('hls');
  return true;
}
