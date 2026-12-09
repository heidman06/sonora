// Builder pur des mixes personnalises (design mixes rev.2). Zero sqlite/reseau.
// Determinisme : tri stable + troncature AVANT tirage seedé (userId, seedJour UTC, mixKey).
import { CATALOGUE, ARTIST_MAP, POOL_NEUTRE, composerMoods, toucherMoods, normaliser, normaliserArtiste } from './musique-moods.mjs';
import { classerEcoute } from './ecoute.mjs';

export const MIXES_VERSION = 3;
export const COQUILLES = ['moodNew', 'moodChill', 'moodPhonk'];

function hashGraine(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function melangerSeede(liste, graine) {
  const rnd = mulberry32(hashGraine(graine));
  const a = liste.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
  return a;
}
function uniques(tracks) {
  const vus = new Set(); const out = [];
  for (const t of tracks) { if (!t || !t.videoId || vus.has(t.videoId)) continue; vus.add(t.videoId); out.push(t); }
  return out;
}
function jaccard(a, b) {
  const sa = new Set(a.map((t) => t.videoId)); const sb = new Set(b.map((t) => t.videoId));
  let inter = 0; for (const x of sa) if (sb.has(x)) inter++;
  const union = sa.size + sb.size - inter;
  return union ? inter / union : 0;
}
const nt = (row, source, seed) => ({ videoId: row.video_id || row.videoId || '', title: row.title || '', artist: row.artist || '', duration: Number(row.duration) || 0, seed: seed || row.artist || '', source });

// ---------- moment de la journée (heure locale de l'utilisateur) ----------
export const CRENEAUX = ['matin', 'aprem', 'soir', 'nuit'];
export function creneauPour(heure) {
  if (heure >= 5 && heure < 11) return 'matin';
  if (heure >= 11 && heure < 17) return 'aprem';
  if (heure >= 17 && heure < 22) return 'soir';
  return 'nuit';
}
/** Heure locale (0-23) d'un horodatage SQLite UTC 'YYYY-MM-DD HH:MM:SS', tz en minutes (+60 = UTC+1). */
export function heureLocale(at, tzMin) {
  const iso = String(at || '').replace(' ', 'T');
  const t = Date.parse(iso.endsWith('Z') ? iso : iso + 'Z');
  if (!Number.isFinite(t)) return -1;
  return new Date(t + (Number(tzMin) || 0) * 60000).getUTCHours();
}
const LABEL_CRENEAU = { matin: 'mixMatin', aprem: 'mixAprem', soir: 'mixSoir', nuit: 'mixNuit' };
const PROFIL_CRENEAU = { matin: 'montee', aprem: 'arc', soir: 'arc', nuit: 'descente' };
const BANDE_CRENEAU = { matin: [0.35, 0.7], aprem: [0.5, 0.9], soir: [0.45, 0.85], nuit: [0, 0.55] };
const poidsEcoute = (r) => { const c = classerEcoute(r.listened, r.duration); return c === 'zap' ? 0 : c === 'fini' ? 1.25 : 1; };

// ---------- ordre par énergie (montée progressive, pic, redescente) ----------
function courbe(profil, x) {
  if (profil === 'montee') return 0.1 + 0.85 * x;
  if (profil === 'descente') return 0.95 - 0.85 * x;
  return x < 0.7 ? 0.15 + 0.85 * (x / 0.7) : 1 - 0.55 * ((x - 0.7) / 0.3);
}
function eviterMemeArtiste(list) {
  const a = list.slice();
  const art = (t) => normaliserArtiste(t.artist) || '';
  for (let i = 1; i < a.length; i++) {
    const p = art(a[i - 1]);
    if (!p || art(a[i]) !== p) continue;
    for (let j = i + 1; j < Math.min(a.length, i + 4); j++) {
      if (art(a[j]) !== p) { const t = a[i]; a[i] = a[j]; a[j] = t; break; }
    }
  }
  return a;
}
/**
 * Permutation déterministe d'un mix selon l'énergie de ses titres : les rangs d'énergie suivent
 * une courbe (arc / montée / descente) avec un léger aléa seedé ; titres non analysés intercalés.
 * Moins de la moitié des titres analysés : ordre inchangé. Même ensemble en sortie.
 */
export function ordonnerEnergie(tracks, energieDe, profil, graine) {
  const n = tracks.length;
  if (n < 6 || typeof energieDe !== 'function') return tracks;
  const connus = [], inconnus = [];
  for (const t of tracks) { const e = energieDe(t.videoId); if (typeof e === 'number' && Number.isFinite(e)) connus.push({ t, e }); else inconnus.push(t); }
  const m = connus.length;
  if (m < Math.max(6, Math.ceil(n * 0.5))) return tracks;
  const rnd = mulberry32(hashGraine(String(graine) + ':energie'));
  const cibles = Array.from({ length: m }, (_, i) => ({ i, q: courbe(profil, m === 1 ? 0 : i / (m - 1)) + (rnd() - 0.5) * 0.16 }));
  cibles.sort((a, b) => (a.q - b.q) || (a.i - b.i));
  const parEnergie = connus.slice().sort((a, b) => a.e - b.e);
  const seq = new Array(m);
  cibles.forEach((c, k) => { seq[c.i] = parEnergie[k].t; });
  let out = seq;
  if (inconnus.length) {
    out = [];
    const pas = n / inconnus.length;
    let k = 0, u = 0;
    for (let pos = 0; pos < n; pos++) {
      const tour = u < inconnus.length && (k >= m || pos >= Math.floor(u * pas + pas / 2));
      out.push(tour ? inconnus[u++] : seq[k++]);
    }
  }
  return eviterMemeArtiste(out);
}

// ---------- ambiances détectées au son (relatives à la bibliothèque du compte) ----------
export function seuilsSonores(energies) {
  const e = (energies || []).filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (e.length < 20) return null;
  const q = (p) => e[Math.min(e.length - 1, Math.floor(p * (e.length - 1)))];
  return { calme: Math.min(q(0.2), 0.55), fort: Math.max(q(0.75), 0.6) };
}
export function moodsSonores(a, seuils) {
  if (!a || !seuils || !Number.isFinite(a.energy)) return [];
  const ids = [];
  const bpm = Number(a.bpm) || 0;
  if (a.energy <= seuils.calme) ids.push('moodChill');
  if (a.energy >= seuils.fort) {
    if (bpm >= 112) ids.push('moodWorkout');
    if (bpm >= 92 && bpm <= 136) ids.push('moodParty');
  }
  return ids.slice(0, 2);
}
const PROFIL_MOOD = { moodChill: 'descente', moodFocus: 'descente', moodWorkout: 'montee' };

export function composerMixes({ userId, seedJour, affinites, likes, history90, playlists, boucle, archives, rejetes, recos, corpusDistincts, audio, zappes, moment }) {
  if (corpusDistincts < 10) {
    return { v: MIXES_VERSION, cold: true, seed: seedJour, mixes: COQUILLES.map((moodId, i) => ({ key: 'cold' + (i + 1), labelKey: moodId, moodId, n: undefined, subtitleKey: 'mixColdSub', seeds: [], count: 0, cover: [], tracks: [] })) };
  }
  const rej = rejetes instanceof Set ? rejetes : new Set(rejetes || []);
  // Titres zappés à répétition : retirés de tous les mix (favoris compris), jamais de la bibliothèque.
  const zap = zappes instanceof Set ? zappes : new Set(zappes || []);
  const audioMap = audio instanceof Map ? audio : new Map();
  const energieDe = (id) => { const a = audioMap.get(id); return a && Number.isFinite(a.energy) ? a.energy : undefined; };
  const corpus = new Map();
  const add = (rows, source) => { for (const r of rows || []) { const t = nt(r, source); if (t.videoId && !rej.has(t.videoId) && !corpus.has(t.videoId)) corpus.set(t.videoId, t); } };
  add(likes, 'like'); add(history90, 'history'); add(playlists, 'playlist'); add(boucle, 'history'); add(archives, 'archive');
  const all = Array.from(corpus.values());
  const parArtiste = new Map();
  for (const t of all) { const n = normaliserArtiste(t.artist); if (!n) continue; if (!parArtiste.has(n)) parArtiste.set(n, []); parArtiste.get(n).push(t); }
  const graine = (key) => userId + ':' + seedJour + ':' + key;
  const mixes = [];
  const emit = (m) => { if (m.tracks.length) mixes.push(m); };
  const mk = (key, labelKey, extra, tracks, permuter, profil) => {
    let list = uniques(tracks).filter((t) => !zap.has(t.videoId)).slice(0, 50);
    if (permuter) list = melangerSeede(list, graine(key));
    if (profil) list = ordonnerEnergie(list, energieDe, profil, graine(key));
    return Object.assign({ key, labelKey, count: list.length, cover: list.slice(0, 4).map((t) => t.videoId), tracks: list }, extra);
  };
  // deco : recos entrelacées + complément corpus seedé (jamais secours()/RANDOM)
  const base = uniques((recos || []).filter((r) => r && r.videoId && !rej.has(r.videoId)));
  const complement = melangerSeede(all, graine('deco-complement'));
  // « Parce que tu écoutes X · Y » : les deux artistes qui ont le plus nourri les découvertes.
  const decoCompte = new Map();
  for (const r of base) {
    if (!r.seed || (r.source !== 'related' && r.source !== 'reco')) continue;
    const n = normaliserArtiste(r.seed);
    if (!n) continue;
    const c = decoCompte.get(n) || { n: 0, brut: String(r.seed) };
    c.n++; decoCompte.set(n, c);
  }
  const decoSeeds = Array.from(decoCompte.entries()).sort((a, b) => (b[1].n - a[1].n) || (a[0] < b[0] ? -1 : 1)).slice(0, 2).map(([, c]) => ({ t: 'artist', v: c.brut }));
  emit(mk('deco', 'mixDeco', decoSeeds.length ? { subtitleKey: null, seeds: decoSeeds } : { subtitleKey: 'mixDecoSub', seeds: [] }, base.concat(complement), false));
  // boucle : classement COUNT desc déterministe
  const boucleRows = (boucle || []).filter((r) => Number(r.c) >= 2);
  if (new Set(boucleRows.map((r) => r.video_id)).size >= 5) {
    const trs = boucleRows.map((r) => corpus.get(r.video_id) || nt(r, 'history'));
    emit(mk('boucle', 'mixBoucle', { subtitleKey: 'mixBoucleSub', seeds: [] }, trs.concat(likes.slice(0, 20).map((r) => nt(r, 'like'))), false));
  }
  // favoris : troncature 50 puis permutation seedée
  if ((likes || []).length >= 3) {
    const trs = likes.slice(0, 50).map((r) => nt(r, 'like'));
    const comp = history90.slice(0, 20).map((r) => nt(r, 'history'));
    emit(mk('favoris', 'mixFavoris', { subtitleKey: 'mixFavorisSub', seeds: [] }, trs.concat(comp), true, 'arc'));
  }
  // daily : ancres affinites, groupage JS normalisé, voisins ARTIST_MAP
  const ancres = [];
  const vusA = new Set();
  for (const seuil of [6.0, 4.0]) {
    for (const a of affinites || []) {
      if (ancres.length >= 4) break;
      if (a.p < seuil) continue;
      const n = normaliserArtiste(a.artiste);
      if (!n || vusA.has(n)) continue;
      vusA.add(n); ancres.push({ norm: n, brute: a.artiste, p: a.p });
    }
    if (ancres.length >= 3 || mixes.length >= 8) break;
  }
  ancres.forEach((ancre, i) => {
    let trs = (parArtiste.get(ancre.norm) || []).slice();
    trs = trs.concat((recos || []).filter((r) => r && r.seed === ancre.brute));
    if (trs.length >= 10) emit(mk('daily' + (i + 1), 'mixDailyName', { n: i + 1, subtitleKey: null, seeds: [{ t: 'artist', v: ancre.brute }] }, trs, true, 'arc'));
  });
  // mood : score neutre (POOL_NEUTRE), touching partagé
  const scored = composerMoods({ likes: (likes || []).map((l) => ({ title: l.title, artist: l.artist })), history: (history90 || []).map((h) => ({ title: h.title, artist: h.artist, at: h.at })), affinites, lang: 'fr', cold: false, pool: POOL_NEUTRE }).moods;
  const touchedParLigne = all.map((t) => ({ t, ids: toucherMoods([{ txt: normaliser((t.title || '') + ' ' + (t.artist || '')), p: 1 }], POOL_NEUTRE) }));
  // Ambiances au son : un titre calme sans « chill » dans son nom compte quand même.
  const seuils = seuilsSonores(all.map((t) => energieDe(t.videoId)).filter((x) => x !== undefined));
  if (seuils) {
    const sonores = new Map();
    for (const x of touchedParLigne) {
      for (const id of moodsSonores(audioMap.get(x.t.videoId), seuils)) {
        if (!x.ids.has(id)) x.ids.set(id, 1);
        sonores.set(id, (sonores.get(id) || 0) + 1);
      }
    }
    for (const m of scored) { const c = sonores.get(m.id); if (c) m.score = (m.score || 0) + Math.min(10, c / 2); }
    scored.sort((a, b) => (b.score - a.score));
  }
  const moodsPris = [];
  for (const seuil of [8, 4]) {
    for (const m of scored) {
      if (moodsPris.length >= 4) break;
      if (m.id === 'moodNew' || m.score < seuil || moodsPris.includes(m.id)) continue;
      moodsPris.push(m.id);
    }
    if (moodsPris.length >= 3 || mixes.length >= 8) break;
  }
  moodsPris.forEach((moodId, i) => {
    const trs = touchedParLigne.filter((x) => x.ids.has(moodId)).map((x) => x.t);
    for (const [n, ids] of ARTIST_MAP.entries()) if (ids.includes(moodId)) trs.push(...(parArtiste.get(n) || []));
    if (trs.length < 15) return;
    const compte = new Map();
    for (const t of trs) { const n = normaliserArtiste(t.artist); if (n) compte.set(n, (compte.get(n) || 0) + 1); }
    const top = Array.from(compte.entries()).sort((a, b) => b[1] - a[1]).slice(0, 2);
    const brut = (n) => { const hit = trs.find((t) => normaliserArtiste(t.artist) === n); return hit ? hit.artist : n; };
    emit(mk('mood' + (i + 1), 'mixMoodName', { moodId, subtitleKey: null, seeds: top.map(([n]) => ({ t: 'artist', v: brut(n) })) }, trs, true, PROFIL_MOOD[moodId] || 'arc'));
  });
  // archives
  if (new Set((archives || []).map((r) => r.video_id)).size >= 30) {
    emit(mk('archives', 'mixArchives', { subtitleKey: 'mixArchivesSub', seeds: [] }, (archives || []).slice(0, 50).map((r) => corpus.get(r.video_id) || nt(r, 'archive')), true, 'arc'));
  }
  // escalier vers >= 8
  if (mixes.length < 8 && new Set(history90.map((r) => r.video_id)).size >= 10) {
    emit(mk('rotation', 'mixRotation', { subtitleKey: null, seeds: [{ t: 'key', v: 'history' }] }, history90.slice(0, 50).map((r) => nt(r, 'history')), true, 'arc'));
  }
  if (mixes.length < 8 && (playlists || []).length >= 10) {
    emit(mk('vrac', 'mixVrac', { subtitleKey: null, seeds: [{ t: 'key', v: 'playlists' }] }, playlists.slice(0, 50).map((r) => nt(r, 'playlist')), true, 'arc'));
  }
  // moment : ce que tu écoutes à cette heure-ci (créneau local), sinon bande d'énergie du créneau
  if (moment && LABEL_CRENEAU[moment.creneau]) {
    const cr = moment.creneau;
    const parTitre = new Map();
    const artSlot = new Map();
    for (const r of history90 || []) {
      const id = r.video_id;
      if (!id || rej.has(id) || zap.has(id)) continue;
      const p = poidsEcoute(r);
      if (!p) continue;
      const h = heureLocale(r.at, moment.tz);
      if (h < 0) continue;
      const e = parTitre.get(id) || { t: corpus.get(id) || nt(r, 'history'), slot: 0, total: 0 };
      e.total += p;
      if (creneauPour(h) === cr) {
        e.slot += p;
        const a = normaliserArtiste(r.artist);
        if (a) artSlot.set(a, (artSlot.get(a) || 0) + p);
      }
      parTitre.set(id, e);
    }
    const dansCreneau = Array.from(parTitre.values()).filter((e) => e.slot > 0);
    const brutA = (n) => { const hit = all.find((t) => normaliserArtiste(t.artist) === n); return hit ? hit.artist : n; };
    let trs = [];
    let seedsM = [];
    if (dansCreneau.length >= 8) {
      const sc = (e) => e.slot * (e.slot + 1) / (e.total + 2);
      dansCreneau.sort((a, b) => (sc(b) - sc(a)) || (a.t.videoId < b.t.videoId ? -1 : 1));
      trs = dansCreneau.slice(0, 30).map((e) => e.t);
      const topArt = Array.from(artSlot.entries()).sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : 1)).slice(0, 3);
      for (const [n] of topArt) trs.push(...(parArtiste.get(n) || []).slice(0, 8));
      trs.push(...(recos || []).filter((r) => r && r.videoId && !rej.has(r.videoId) && topArt.some(([n]) => normaliserArtiste(r.seed) === n || normaliserArtiste(r.artist) === n)).slice(0, 10));
      seedsM = topArt.slice(0, 2).map(([n]) => ({ t: 'artist', v: brutA(n) }));
    } else {
      const [lo, hi] = BANDE_CRENEAU[cr];
      const mil = (lo + hi) / 2;
      const avecE = all.filter((t) => { const e = energieDe(t.videoId); return e !== undefined && e >= lo && e <= hi; });
      if (audioMap.size >= 20) trs = avecE.sort((a, b) => (Math.abs(energieDe(a.videoId) - mil) - Math.abs(energieDe(b.videoId) - mil)) || (a.videoId < b.videoId ? -1 : 1)).slice(0, 50);
    }
    if (uniques(trs).filter((t) => !zap.has(t.videoId)).length >= 12) {
      emit(mk('moment', LABEL_CRENEAU[cr], seedsM.length ? { subtitleKey: null, seeds: seedsM } : { subtitleKey: 'mixMomentSub', seeds: [] }, trs, true, PROFIL_CRENEAU[cr]));
    }
  }
  // anti-doublon Jaccard > 0.8 : suppression du moindre prioritaire
  const prio = (k) => k === 'moment' ? -1 : k === 'deco' ? 0 : k === 'favoris' ? 1 : k === 'boucle' ? 2 : k.startsWith('daily') ? 3 : k.startsWith('mood') ? 4 : k === 'archives' ? 5 : k === 'rotation' ? 6 : 7;
  const garde = [];
  for (const m of mixes.slice().sort((a, b) => prio(a.key) - prio(b.key))) {
    // deco = mix découverte : recouvrement assummé, exempté de la suppression
    if (m.key !== 'deco' && garde.some((g) => g.key !== 'deco' && jaccard(g.tracks, m.tracks) > 0.8)) continue;
    garde.push(m);
  }
  return { v: MIXES_VERSION, cold: false, seed: seedJour, mixes: garde.slice(0, 12) };
}