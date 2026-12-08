import { useId } from 'react'

/** Chemin du « S » Sonora (onde sonore), repère 64×64 — identique à l'icône de l'app. */
export const BRAND_S = 'M41.4 16.8A10.6 9 0 1 0 32 30A10.6 9 0 1 1 22.6 43.2'

/** Logo Sonora : le « S » en dégradé corail → rose → violet. Décoratif (le nom suit en texte). */
export function BrandMark({ className = 'brand-mark' }: { className?: string }) {
  // Un dégradé par instance : un <defs> dans un parent masqué (display:none) ne peint pas ailleurs.
  const gid = 'bm' + useId().replace(/[^a-zA-Z0-9_-]/g, '')
  return (
    <svg className={className} viewBox="16 7 32 46" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={gid} gradientUnits="userSpaceOnUse" x1="42" y1="12" x2="22" y2="50">
          <stop offset="0" stopColor="#ff8a5c" />
          <stop offset=".45" stopColor="#ff2d5e" />
          <stop offset="1" stopColor="#9d5bff" />
        </linearGradient>
      </defs>
      <path d={BRAND_S} fill="none" stroke={'url(#' + gid + ')'} strokeWidth="7" strokeLinecap="round" />
    </svg>
  )
}
