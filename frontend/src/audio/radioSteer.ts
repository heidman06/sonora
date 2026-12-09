// Radio adaptative (pur, testable) : la radio s'éloigne de ce que tu zappes, se recentre sur ce
// que tu aimes ou écoutes jusqu'au bout, et se remplit quand la file s'épuise.
import type { Track } from '../lib/types'
import type { ListenKind } from './listenTracker'

export interface RadioSession {
  seed: string
  /** Titres aimés pendant la radio (graines prioritaires, le plus récent en dernier). */
  liked: string[]
  /** Zaps par artiste (nom normalisé). */
  skips: Record<string, number>
  /** Zaps consécutifs demandés par l'utilisateur. */
  streak: number
  /** Dernier titre écouté en grande partie. */
  lastDone: string
  busy: boolean
}

export const REFILL_BELOW = 5
export const ARTIST_SKIP_LIMIT = 2

export const normArtist = (a?: string): string => String(a || '').trim().toLowerCase()

export function newRadio(seed: string): RadioSession {
  return { seed, liked: [], skips: {}, streak: 0, lastDone: '', busy: false }
}

/** Bilan d'un titre quitté. Retourne true s'il faut réorienter la file. */
export function noteFinal(r: RadioSession, t: { id: string; artist: string }, kind: ListenKind, natural: boolean): boolean {
  if (kind === 'zap' && !natural) {
    const a = normArtist(t.artist)
    if (a) r.skips[a] = (r.skips[a] || 0) + 1
    r.streak += 1
    return r.streak >= 2 || (!!a && r.skips[a] >= ARTIST_SKIP_LIMIT)
  }
  r.streak = 0
  if (kind !== 'zap') r.lastDone = t.id
  return false
}

export function noteLike(r: RadioSession, id: string): void {
  r.liked = r.liked.filter((x) => x !== id).concat(id).slice(-10)
}

/** Graine du prochain remplissage : dernier titre aimé, sinon dernier titre écouté, sinon graine de départ. */
export function nextSeed(r: RadioSession): string {
  return r.liked[r.liked.length - 1] || r.lastDone || r.seed
}

const avoided = (r: RadioSession, t: Track): boolean => (r.skips[normArtist(t.artist)] || 0) >= ARTIST_SKIP_LIMIT

/** Titres à venir : ceux des artistes zappés à répétition passent en fin de file. */
export function reorderUpcoming(upcoming: Track[], r: RadioSession): Track[] {
  const keep = upcoming.filter((t) => !avoided(r, t))
  const later = upcoming.filter((t) => avoided(r, t))
  return keep.concat(later)
}

/** Nouveaux titres sans doublon (file actuelle, déjà joués) ni artiste zappé à répétition. */
export function freshTracks(fresh: Track[], queue: Track[], r: RadioSession): Track[] {
  const seen = new Set(queue.map((t) => t.id))
  const out: Track[] = []
  for (const t of fresh) {
    if (!t?.id || seen.has(t.id) || avoided(r, t)) continue
    seen.add(t.id)
    out.push(t)
  }
  return out
}

/** Réorientation après des zaps : on garde le passé et le titre en cours, la suite est remplacée. */
export function steeredQueue(queue: Track[], currentIndex: number, fresh: Track[], r: RadioSession): Track[] {
  const head = queue.slice(0, currentIndex + 1)
  const upcoming = reorderUpcoming(queue.slice(currentIndex + 1), r)
  const nouveaux = freshTracks(fresh, head, r)
  if (nouveaux.length >= 6) return head.concat(nouveaux, upcoming.filter((t) => !nouveaux.some((n) => n.id === t.id))).slice(0, Math.max(queue.length, head.length + 40))
  return head.concat(upcoming)
}
