// Reprise automatique après un incident (erreur réseau, flux bloqué, retour dans l'app).
// Règle : on ne relance le son que si l'écoute était réellement en cours, ou demandée à
// l'instant. Avant, rouvrir l'app après une pause relançait le dernier titre tout seul
// (« Reconnexion… »), gênant en public.

/** Une demande de lecture plus récente que ça couvre encore les incidents de démarrage. */
export const RECENT_REQUEST_MS = 15000
/** Progression récente : couvre un « pause » émis par le système juste avant l'erreur. */
export const RECENT_PROGRESS_MS = 10000
/** Absence (app en arrière-plan) au-delà de laquelle une lecture figée n'est plus reprise. */
export const AWAY_MS = 60000

export interface ResumeState {
  now: number
  lastPlayRequestAt: number
  /** L'interface considère la lecture en cours (événements play/pause du lecteur). */
  playing: boolean
  /** Faux dès que l'utilisateur met en pause (bouton, écran verrouillé). */
  intent: boolean
  lastProgressAt: number
  /** Retour dans l'app après une absence sans écoute réelle. */
  blocked: boolean
}

export function mayAutoResume(s: ResumeState): boolean {
  if (!s.intent) return false // pause demandée par l'utilisateur : jamais de reprise
  if (s.now - s.lastPlayRequestAt < RECENT_REQUEST_MS) return true
  if (s.blocked) return false
  return s.playing || s.now - s.lastProgressAt < RECENT_PROGRESS_MS
}

/** Retour dans l'app : la lecture n'a pas avancé pendant une longue absence (iOS l'a figée). */
export function frozenWhileAway(s: { awayMs: number; progressed: boolean }): boolean {
  return s.awayMs >= AWAY_MS && !s.progressed
}
