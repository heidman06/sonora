// Mix « DJ » : ordre par énergie, mix du moment (créneau local), ambiances au son, zaps exclus.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as MX from '../server/musique-mixes.mjs';

const vid = (p, i) => (p + String(i).padStart(9, '0')).slice(0, 11);
const ids = (l) => l.map((t) => t.videoId);

function spearman(xs) {
  // corrélation rang(position) / rang(valeur)
  const n = xs.length;
  const r = xs.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v).map((x, k) => ({ i: x.i, k }));
  const rang = new Array(n); r.forEach((x) => { rang[x.i] = x.k; });
  let s = 0; for (let i = 0; i < n; i++) s += (i - rang[i]) ** 2;
  return 1 - 6 * s / (n * (n * n - 1));
}

test('creneauPour / heureLocale: bornes et fuseau', () => {
  const att = { 0: 'nuit', 4: 'nuit', 5: 'matin', 10: 'matin', 11: 'aprem', 16: 'aprem', 17: 'soir', 21: 'soir', 22: 'nuit', 23: 'nuit' };
  for (const [h, c] of Object.entries(att)) assert.equal(MX.creneauPour(Number(h)), c, 'h=' + h);
  assert.equal(MX.heureLocale('2026-03-01 23:30:00', 60), 0);
  assert.equal(MX.heureLocale('2026-03-01 23:30:00', -300), 18);
  assert.equal(MX.heureLocale('2026-03-01 23:30:00', 0), 23);
  assert.equal(MX.heureLocale('n importe quoi', 60), -1);
});

const piste = (n, energie, artistes = 5) => Array.from({ length: n }, (_, i) => ({ videoId: vid('EN', i), title: 't' + i, artist: 'Art' + (i % artistes) }));

test('ordonnerEnergie: même ensemble, déterministe, suit la courbe demandée', () => {
  const l = piste(30);
  const e = new Map(l.map((t, i) => [t.videoId, ((i * 37) % 30) / 30]));
  const de = (id) => e.get(id);
  for (const profil of ['montee', 'descente', 'arc']) {
    const a = MX.ordonnerEnergie(l, de, profil, 'g1');
    assert.deepEqual(ids(a).slice().sort(), ids(l).slice().sort(), profil + ' : même ensemble');
    assert.deepEqual(ids(a), ids(MX.ordonnerEnergie(l, de, profil, 'g1')), profil + ' : déterministe');
  }
  const montee = MX.ordonnerEnergie(l, de, 'montee', 'g1').map((t) => e.get(t.videoId));
  const descente = MX.ordonnerEnergie(l, de, 'descente', 'g1').map((t) => e.get(t.videoId));
  assert.ok(spearman(montee) > 0.8, 'montée ' + spearman(montee));
  assert.ok(spearman(descente) < -0.8, 'descente ' + spearman(descente));
  // Arc : pic d'énergie entre 50 et 90 % du mix, début et fin plus calmes que le pic.
  const arc = MX.ordonnerEnergie(l, de, 'arc', 'g1').map((t) => e.get(t.videoId));
  const iMax = arc.indexOf(Math.max(...arc));
  assert.ok(iMax >= 15 && iMax <= 27, 'pic à ' + iMax);
  const moy = (x) => x.reduce((s, v) => s + v, 0) / x.length;
  assert.ok(moy(arc.slice(0, 5)) < moy(arc.slice(18, 24)));
  assert.ok(moy(arc.slice(-3)) < moy(arc.slice(18, 24)));
  // Graine différente : ordre différent (aléa léger), ensemble identique.
  assert.notDeepEqual(ids(MX.ordonnerEnergie(l, de, 'arc', 'g1')), ids(MX.ordonnerEnergie(l, de, 'arc', 'g2')));
});

test('ordonnerEnergie: trop peu analysé → ordre inchangé ; inconnus intercalés ; pas deux fois le même artiste', () => {
  const l = piste(20);
  const peu = new Map(l.slice(0, 9).map((t, i) => [t.videoId, i / 9]));
  assert.deepEqual(ids(MX.ordonnerEnergie(l, (id) => peu.get(id), 'arc', 'g')), ids(l), '< 50 % analysés');
  assert.deepEqual(ids(MX.ordonnerEnergie(l.slice(0, 5), () => 0.5, 'arc', 'g')), ids(l.slice(0, 5)), '< 6 titres');
  assert.deepEqual(ids(MX.ordonnerEnergie(l, null, 'arc', 'g')), ids(l), 'sans énergie');
  const assez = new Map(l.slice(0, 14).map((t, i) => [t.videoId, i / 14]));
  const o = MX.ordonnerEnergie(l, (id) => assez.get(id), 'arc', 'g');
  assert.deepEqual(ids(o).slice().sort(), ids(l).slice().sort());
  const posInconnus = o.map((t, i) => (assez.has(t.videoId) ? -1 : i)).filter((i) => i >= 0);
  assert.equal(posInconnus.length, 6);
  assert.ok(posInconnus[0] < 10 && posInconnus[5] >= 10, 'inconnus répartis : ' + posInconnus);
  // Deux artistes en alternance stricte possible : jamais deux à la suite.
  const deux = piste(12, 0, 2);
  const e2 = new Map(deux.map((t, i) => [t.videoId, i < 6 ? 0.1 + i / 100 : 0.9 + i / 100]));
  const r = MX.ordonnerEnergie(deux, (id) => e2.get(id), 'montee', 'g');
  let suites = 0; for (let i = 1; i < r.length; i++) if (r[i].artist === r[i - 1].artist) suites++;
  assert.ok(suites <= 2, 'même artiste à la suite : ' + suites);
});

test('seuilsSonores / moodsSonores: relatifs au corpus, BPM pour sport/fête', () => {
  assert.equal(MX.seuilsSonores([0.1, 0.2]), null, '< 20 analyses');
  const s = MX.seuilsSonores(Array.from({ length: 40 }, (_, i) => i / 40));
  assert.ok(s.calme <= 0.55 && s.fort >= 0.6);
  const doux = MX.seuilsSonores(Array.from({ length: 40 }, () => 0.9));
  assert.equal(doux.calme, 0.55, 'bibliothèque très énergique : calme plafonné');
  const seuils = { calme: 0.3, fort: 0.7 };
  assert.deepEqual(MX.moodsSonores({ energy: 0.2, bpm: 80 }, seuils), ['moodChill']);
  assert.deepEqual(MX.moodsSonores({ energy: 0.8, bpm: 128 }, seuils), ['moodWorkout', 'moodParty']);
  assert.deepEqual(MX.moodsSonores({ energy: 0.8, bpm: 100 }, seuils), ['moodParty']);
  assert.deepEqual(MX.moodsSonores({ energy: 0.8, bpm: 150 }, seuils), ['moodWorkout']);
  assert.deepEqual(MX.moodsSonores({ energy: 0.5, bpm: 120 }, seuils), []);
  assert.deepEqual(MX.moodsSonores(null, seuils), []);
  assert.deepEqual(MX.moodsSonores({ energy: 0.2 }, null), []);
});

// ---------- composerMixes ----------
const ARTISTES = ['Nova', 'Orbe', 'Pulse', 'Quartz', 'Rive', 'Sable'];
function corpus() {
  const likes = Array.from({ length: 60 }, (_, i) => ({ video_id: vid('LK', i), title: 'titre ' + i, artist: ARTISTES[i % 6], duration: 200 }));
  return {
    userId: 7, seedJour: '2026-12-08', affinites: ARTISTES.map((a, i) => ({ artiste: a, p: 9 - i })),
    likes, history90: [], playlists: [], boucle: [], archives: [], rejetes: new Set(), recos: [], corpusDistincts: 60,
  };
}

test('composerMixes: sans moment ni audio, aucun mix « moment » (compatibilité)', () => {
  const r = MX.composerMixes(corpus());
  assert.ok(r.mixes.length >= 3);
  assert.ok(!r.mixes.some((m) => m.key === 'moment'));
  assert.equal(r.v, MX.MIXES_VERSION);
});

test('composerMixes: mix du moment depuis les écoutes du créneau local, zaps ignorés', () => {
  const c = corpus();
  // Soir à UTC+1 : 18-21 h locales = 17-20 h UTC. Matin : 7 h locales = 6 h UTC.
  const h = [];
  for (let i = 0; i < 12; i++) h.push({ video_id: vid('LK', i), title: 'titre ' + i, artist: ARTISTES[i % 6], at: '2026-12-0' + (1 + (i % 7)) + ' 1' + (7 + (i % 3)) + ':00:00', duration: 200, listened: 200 });
  for (let i = 30; i < 45; i++) h.push({ video_id: vid('LK', i), title: 'titre ' + i, artist: ARTISTES[i % 6], at: '2026-12-02 06:00:00', duration: 200, listened: 200 });
  // Zappé le soir : ne doit pas compter.
  h.push({ video_id: vid('ZZ', 1), title: 'zap', artist: 'Zappé', at: '2026-12-03 18:00:00', duration: 200, listened: 4 });
  const soir = MX.composerMixes(Object.assign(c, { history90: h, moment: { creneau: 'soir', tz: 60 } }));
  const m = soir.mixes.find((x) => x.key === 'moment');
  assert.ok(m, 'mix du moment présent');
  assert.equal(m.labelKey, 'mixSoir');
  assert.ok(m.seeds.length >= 1 && m.seeds.every((s) => s.t === 'artist'));
  assert.equal(m.subtitleKey, null);
  const soirIds = new Set(Array.from({ length: 12 }, (_, i) => vid('LK', i)));
  const tete = m.tracks.slice(0, 12).filter((t) => soirIds.has(t.videoId)).length;
  assert.ok(m.tracks.filter((t) => soirIds.has(t.videoId)).length === 12, 'tous les titres du soir présents');
  assert.ok(tete >= 1);
  assert.ok(!m.tracks.some((t) => t.videoId === vid('ZZ', 1)));
  assert.equal(soir.mixes[0].key, 'moment', 'priorité en tête');
  const matin = MX.composerMixes(Object.assign(corpus(), { history90: h, moment: { creneau: 'matin', tz: 60 } }));
  const mm = matin.mixes.find((x) => x.key === 'moment');
  assert.ok(mm && mm.labelKey === 'mixMatin');
  // Nuit : rien écouté à cette heure, pas d'analyse → pas de mix du moment.
  const nuit = MX.composerMixes(Object.assign(corpus(), { history90: h, moment: { creneau: 'nuit', tz: 60 } }));
  assert.ok(!nuit.mixes.some((x) => x.key === 'moment'));
});

test('composerMixes: créneau sans historique → bande d\'énergie (≥ 20 analyses)', () => {
  const c = corpus();
  const audio = new Map(c.likes.map((l, i) => [l.video_id, { energy: (i % 20) / 20, bpm: 100 }]));
  const r = MX.composerMixes(Object.assign(c, { audio, moment: { creneau: 'nuit', tz: 60 } }));
  const m = r.mixes.find((x) => x.key === 'moment');
  assert.ok(m, 'mix nuit par énergie');
  assert.equal(m.labelKey, 'mixNuit');
  assert.equal(m.subtitleKey, 'mixMomentSub');
  assert.deepEqual(m.seeds, []);
  assert.ok(m.tracks.every((t) => audio.get(t.videoId).energy <= 0.55), 'nuit : titres calmes seulement');
});

test('composerMixes: titres zappés retirés de tous les mix', () => {
  const c = corpus();
  const zappes = new Set([vid('LK', 0), vid('LK', 6), vid('LK', 12)]);
  const r = MX.composerMixes(Object.assign(c, { zappes }));
  assert.ok(r.mixes.length >= 3);
  for (const m of r.mixes) {
    assert.ok(!m.tracks.some((t) => zappes.has(t.videoId)), m.key);
    assert.equal(m.count, m.tracks.length);
  }
});

test('composerMixes: ordre par énergie appliqué aux mix quand l\'audio est connu', () => {
  const c = corpus();
  const audio = new Map(c.likes.map((l, i) => [l.video_id, { energy: ((i * 7) % 60) / 60, bpm: 110 }]));
  const r = MX.composerMixes(Object.assign(c, { audio }));
  const fav = r.mixes.find((m) => m.key === 'favoris');
  const e = fav.tracks.map((t) => audio.get(t.videoId).energy);
  const moy = (x) => x.reduce((s, v) => s + v, 0) / x.length;
  const n = e.length;
  assert.ok(moy(e.slice(0, Math.floor(n * 0.2))) < moy(e.slice(Math.floor(n * 0.55), Math.floor(n * 0.85))), 'arc : début plus calme que le pic');
  // Sans audio : mêmes titres (l'ordre par énergie ne change pas l'ensemble).
  const sans = MX.composerMixes(corpus()).mixes.find((m) => m.key === 'favoris');
  assert.deepEqual(ids(fav.tracks).slice().sort(), ids(sans.tracks).slice().sort());
});

test('composerMixes: ambiances détectées au son sans mot-clé dans les titres', () => {
  const c = corpus();
  const audio = new Map();
  c.likes.forEach((l, i) => {
    if (i < 25) audio.set(l.video_id, { energy: 0.15, bpm: 80 });
    else if (i < 40) audio.set(l.video_id, { energy: 0.5, bpm: 100 });
    else audio.set(l.video_id, { energy: 0.85, bpm: 128 });
  });
  const sans = MX.composerMixes(corpus());
  assert.ok(!sans.mixes.some((m) => m.moodId === 'moodChill'), 'titres neutres : pas de chill sans le son');
  const r = MX.composerMixes(Object.assign(c, { audio }));
  const chill = r.mixes.find((m) => m.moodId === 'moodChill');
  assert.ok(chill, 'chill détecté au son : ' + r.mixes.map((m) => m.key + ':' + (m.moodId || '')).join(','));
  assert.ok(chill.tracks.every((t) => audio.get(t.videoId).energy <= 0.15));
});

test('composerMixes: découverte « Parce que tu écoutes X · Y » depuis les recos', () => {
  const c = corpus();
  c.recos = [
    ...Array.from({ length: 6 }, (_, i) => ({ videoId: vid('RE', i), title: 'r' + i, artist: 'Nouveau' + i, seed: 'Orbe', source: 'related' })),
    ...Array.from({ length: 3 }, (_, i) => ({ videoId: vid('RF', i), title: 'r' + i, artist: 'Autre' + i, seed: 'Nova', source: 'reco' })),
    { videoId: vid('RG', 0), title: 'x', artist: 'X', seed: 'Sable', source: 'secours' },
  ];
  const deco = MX.composerMixes(c).mixes.find((m) => m.key === 'deco');
  assert.deepEqual(deco.seeds, [{ t: 'artist', v: 'Orbe' }, { t: 'artist', v: 'Nova' }]);
  assert.equal(deco.subtitleKey, null);
  const sans = MX.composerMixes(corpus()).mixes.find((m) => m.key === 'deco');
  assert.equal(sans.subtitleKey, 'mixDecoSub');
  assert.deepEqual(sans.seeds, []);
});
