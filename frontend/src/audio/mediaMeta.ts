// Écran verrouillé / centre de contrôle (Media Session) : fonctions pures, testables sans DOM.
import type { Track } from '../lib/types'

const YT_SIZES: Record<string, string> = { mq: '320x180', hq: '480x360', sd: '640x480', maxres: '1280x720' }

/**
 * Pochette : URL absolue (iOS ne résout pas toujours les chemins relatifs) et taille réelle
 * déclarée. Repli sur la vignette same-origin du proxy /api/img pour un titre sans `thumb`.
 * `artMissing` (vidéo supprimée : YouTube n'a plus d'image) → icône Sonora plutôt qu'un carré vide.
 */
export function mediaArtwork(t: Track, base: string, artMissing = false): MediaImage[] {
  if (artMissing && t.kind !== 'episode') {
    try { return [{ src: new URL('icon-maskable-512.png', base).href, sizes: '512x512', type: 'image/png' }] } catch { return [] }
  }
  const raw = t.thumb || (t.kind !== 'episode' && t.id ? '/api/img/vi/' + t.id + '/mqdefault.jpg' : '')
  if (!raw) return []
  let src = ''
  try { src = new URL(raw, base).href } catch { return [] }
  const m = /\/(mq|hq|sd|maxres)default\.jpg(?:$|\?)/.exec(src)
  const sizes = m ? YT_SIZES[m[1]] : undefined
  return [sizes ? { src, sizes, type: 'image/jpeg' } : { src }]
}

/** Titre d'onglet (et repli iOS quand aucune métadonnée n'est appliquée). */
export function documentTitleFor(t: Track | null): string {
  return t && t.title ? t.title + (t.artist ? ' · ' + t.artist : '') : 'Sonora'
}

/**
 * Boutons ±N s : uniquement pour les épisodes. iOS remplace précédent/suivant par « ±10 s »
 * dès que seekbackward/seekforward existent ; la musique garde précédent/suivant.
 */
export function wantsSeekButtons(t: Track | null): boolean {
  return !!t && t.kind === 'episode'
}
