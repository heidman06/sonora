// ============================================================
// ecoute.mjs - écoute réelle : combien de secondes un titre a vraiment été écouté.
//   history.listened (secondes, NULL = inconnu → traité comme aujourd'hui).
//   Zappé  : < 30 s ET (durée inconnue ou < 50 % de la durée).
//   Fini   : ≥ 80 % de la durée.
// ============================================================

import { ARTISTES_VIDES } from './musique-moods.mjs';

export const SEUIL_ZAP_S = 30;
/** Écoute non mesurée (avant v2.27, ou envoi perdu) : au plus 30 min (vidéos de plusieurs heures). */
export const PLAFOND_NON_MESURE_S = 1800;

/** Artiste renseigné et pas un marqueur de métadonnée absente (« NA »…). */
export const sqlArtisteConnu = (col) => '(length(trim(' + col + ')) > 0 AND lower(trim(' + col + ')) NOT IN (' + ARTISTES_VIDES.map((x) => "'" + x.replace(/'/g, "''") + "'").join(', ') + '))';

/**
 * Sous-requête : historique d'un compte avec `s` = secondes d'écoute. Mesurées si connues ; sinon
 * estimées : durée du titre, limitée par le lancement du titre suivant et par PLAFOND_NON_MESURE_S.
 * Un seul paramètre : user_id. Colonnes : id, video_id, title, artist, at, duration, listened, tm_duration, s.
 */
export const SQL_HISTO_SECONDES = '(SELECT h.id, h.video_id, h.title, h.artist, h.at, h.duration, h.listened, tm.duration AS tm_duration, ' +
  'CASE WHEN h.listened IS NOT NULL THEN h.listened ELSE MIN(COALESCE(NULLIF(h.duration, 0), NULLIF(tm.duration, 0), 0), ' + PLAFOND_NON_MESURE_S + ', ' +
  'COALESCE((julianday(LEAD(h.at) OVER (ORDER BY h.at, h.id)) - julianday(h.at)) * 86400.0, 1e9)) END AS s ' +
  'FROM history h LEFT JOIN track_meta tm ON tm.video_id = h.video_id WHERE h.user_id = ?)';

/** Fragments SQL partagés (alias de la table history en paramètre). */
export const sqlZap = (h) => '(' + h + '.listened IS NOT NULL AND ' + h + '.listened < ' + SEUIL_ZAP_S + ' AND (COALESCE(' + h + '.duration, 0) = 0 OR ' + h + '.listened < ' + h + '.duration * 0.5))';
export const sqlFini = (h) => '(' + h + '.listened IS NOT NULL AND COALESCE(' + h + '.duration, 0) > 0 AND ' + h + '.listened >= ' + h + '.duration * 0.8)';
/** Coefficient d'une écoute dans les goûts : zappée 0, finie 1,25, sinon 1 (inconnue comprise). */
export const sqlPoids = (h) => '(CASE WHEN ' + sqlZap(h) + ' THEN 0.0 WHEN ' + sqlFini(h) + ' THEN 1.25 ELSE 1.0 END)';

/** Équivalent JS (tests, client). */
export function classerEcoute(listened, duration) {
  if (listened === null || listened === undefined || !Number.isFinite(Number(listened))) return 'inconnu';
  const l = Number(listened), d = Number(duration) || 0;
  if (l < SEUIL_ZAP_S && (d <= 0 || l < d * 0.5)) return 'zap';
  if (d > 0 && l >= d * 0.8) return 'fini';
  return 'partiel';
}

export function migrerEcoute(d) {
  try {
    const cols = d.prepare('PRAGMA table_info(history)').all();
    if (!cols.some((c) => c.name === 'listened')) d.exec('ALTER TABLE history ADD COLUMN listened INTEGER');
  } catch (e) {}
  try { d.exec('CREATE INDEX IF NOT EXISTS history_user_video ON history (user_id, video_id, id)'); } catch (e) {}
}

/**
 * Enregistre l'écoute réelle sur la dernière entrée d'historique du titre (12 h).
 * Sans entrée récente (titre enchaîné écran verrouillé, jamais signalé) : une entrée est créée.
 * Valeur conservée = maximum reçu (les envois intermédiaires ne font que monter).
 */
export function enregistrerEcoute(d, userId, vid, secondes, duree, titre, artiste) {
  const s = Math.max(0, Math.min(36000, Math.round(Number(secondes) || 0)));
  const dur = Number.isFinite(Number(duree)) && Number(duree) > 0 ? Math.min(36000, Math.round(Number(duree))) : null;
  const row = d.prepare("SELECT id, listened FROM history WHERE user_id = ? AND video_id = ? AND at >= datetime('now', '-12 hour') ORDER BY id DESC LIMIT 1").get(userId, vid);
  if (row) {
    if (row.listened === null || row.listened === undefined || s > row.listened) {
      d.prepare('UPDATE history SET listened = ?, duration = COALESCE(NULLIF(duration, 0), ?) WHERE id = ?').run(s, dur, row.id);
    }
    return { cree: false };
  }
  if (s < 1) return { cree: false };
  d.prepare('INSERT INTO history (user_id, video_id, title, artist, duration, listened) VALUES (?, ?, ?, ?, ?, ?)')
    .run(userId, vid, String(titre || '').slice(0, 300), String(artiste || '').slice(0, 300), dur, s);
  return { cree: true };
}

/** Titres zappés à répétition (≥ 2 zaps sur 60 j, aucune écoute finie) : hors mix/radio/recos. */
export function titresZappes(d, userId) {
  const s = new Set();
  try {
    const rows = d.prepare("SELECT h.video_id, SUM(CASE WHEN " + sqlZap('h') + " THEN 1 ELSE 0 END) AS z, SUM(CASE WHEN " + sqlFini('h') + " THEN 1 ELSE 0 END) AS f FROM history h WHERE h.user_id = ? AND h.at >= datetime('now', '-60 day') AND h.listened IS NOT NULL GROUP BY h.video_id HAVING z >= 2 AND f = 0").all(userId);
    for (const r of rows) s.add(r.video_id);
  } catch (e) {}
  return s;
}

/** Artistes presque toujours zappés (≥ 4 écoutes mesurées sur 60 j, ≥ 75 % de zaps). */
export function artistesZappes(d, userId) {
  const s = new Set();
  try {
    const rows = d.prepare("SELECT lower(trim(h.artist)) AS a, COUNT(*) AS n, SUM(CASE WHEN " + sqlZap('h') + " THEN 1 ELSE 0 END) AS z FROM history h WHERE h.user_id = ? AND h.at >= datetime('now', '-60 day') AND h.listened IS NOT NULL AND " + sqlArtisteConnu('h.artist') + " GROUP BY a HAVING n >= 4 AND z * 1.0 / n >= 0.75").all(userId);
    for (const r of rows) s.add(r.a);
  } catch (e) {}
  return s;
}
