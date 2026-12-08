// Same-origin artwork proxy (hub /api/img): HD, private, cacheable.
import { videoIdOf } from './api'

export type ArtSize = 'mq' | 'hq' | 'maxres'

export function artOf(id: string | null | undefined, size: ArtSize = 'maxres'): string {
  if (!id) return ''
  const f = size === 'maxres' ? 'maxresdefault' : size === 'hq' ? 'hqdefault' : 'mqdefault'
  return '/api/img/vi/' + id + '/' + f + '.jpg'
}

// Streams SearchView (design C17/S7) : vignette same-origin via videoIdOf.
export function thumbOf(item: { url?: string }): string {
  const id = videoIdOf(item.url || '')
  return id ? artOf(id, 'mq') : ''
}

// Pochette absente : vidéo supprimée ou privée, YouTube répond 404 à toutes les tailles alors que
// l'audio reste lisible depuis le cache serveur. Tuile graphite + note (glyphe de l'icône « note »),
// en data URI : l'élément reste un <img>, donc tailles, arrondis et object-fit restent ceux de l'appelant.
const MISSING_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120">' +
  '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#34343b"/><stop offset="1" stop-color="#1b1b20"/></linearGradient>' +
  '<radialGradient id="h" cx=".85" cy=".1" r=".9"><stop offset="0" stop-color="#fa2d55" stop-opacity=".22"/><stop offset="1" stop-color="#fa2d55" stop-opacity="0"/></radialGradient></defs>' +
  '<rect width="120" height="120" fill="url(#g)"/><rect width="120" height="120" fill="url(#h)"/>' +
  '<g transform="translate(36 36) scale(2)" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M9 18V5l11-2v11"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="14" r="3"/></g></svg>'

export const MISSING_ART = 'data:image/svg+xml,' + encodeURIComponent(MISSING_SVG)

// Mémoire de session : un id sans pochette ne refait pas deux 404 à chaque rendu.
const missing = new Set<string>()

export function markArtMissing(id: string | null | undefined): void {
  // Hors ligne, l'échec ne dit rien de YouTube : on ne mémorise pas.
  if (id && (typeof navigator === 'undefined' || navigator.onLine !== false)) missing.add(id)
}

export function isArtMissing(id: string | null | undefined): boolean {
  return !!id && missing.has(id)
}

/**
 * Prochaine source après un échec de chargement : maxres → mq → tuile de repli.
 * Une image de secours (épisode) qui échoue passe aussi à la tuile.
 */
export function nextArt(current: string, id: string | null | undefined): string {
  if (current === MISSING_ART) return MISSING_ART
  if (id && current === artOf(id, 'maxres')) return artOf(id, 'mq')
  markArtMissing(id)
  return MISSING_ART
}
