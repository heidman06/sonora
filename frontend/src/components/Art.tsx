import { useEffect, useState } from 'react'
import { artOf, isArtMissing, MISSING_ART, nextArt, type ArtSize } from '../lib/img'

interface Props { id?: string; className?: string; fallback?: string; size?: ArtSize; eager?: boolean }

function firstSrc(id: string | undefined, fallback: string | undefined, size: ArtSize): string {
  if (id) return isArtMissing(id) ? MISSING_ART : artOf(id, size)
  return fallback || ''
}

// maxres pour les grandes pochettes ; mq (5,7 Ko au lieu de 56 Ko) pour les vignettes ≤ 60 px :
// 60 px sur un écran ×3 = 180 px, la hauteur de mq. Repli mq, puis tuile « pochette absente »
// quand YouTube n'a plus aucune image (vidéo supprimée ou privée) : jamais d'icône d'image cassée.
export function Art({ id, className, fallback, size = 'maxres', eager }: Props) {
  const [src, setSrc] = useState(() => firstSrc(id, fallback, size))
  useEffect(() => { setSrc(firstSrc(id, fallback, size)) }, [id, fallback, size])
  if (!id && !fallback) return <div className={className} style={{ background: 'var(--surface-2)' }} />
  return <img className={className} src={src} alt="" loading={eager ? undefined : 'lazy'} onError={() => setSrc((cur) => nextArt(cur, id))} />
}
