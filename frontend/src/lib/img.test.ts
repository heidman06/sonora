import { describe, expect, it } from 'vitest'
import { artOf, isArtMissing, MISSING_ART, nextArt } from './img'

describe('nextArt (pochette introuvable)', () => {
  it('maxres → mq → tuile de repli, et mémorise l\'id', () => {
    const id = 'v_YncyGfFt4'
    const mq = nextArt(artOf(id, 'maxres'), id)
    expect(mq).toBe(artOf(id, 'mq'))
    expect(isArtMissing(id)).toBe(false)
    expect(nextArt(mq, id)).toBe(MISSING_ART)
    expect(isArtMissing(id)).toBe(true)
  })

  it('la tuile ne reboucle jamais', () => {
    expect(nextArt(MISSING_ART, 'abc')).toBe(MISSING_ART)
  })

  it('image de secours d\'épisode en échec → tuile, sans mémoriser d\'id', () => {
    expect(nextArt('https://cdn.test/show.png', '')).toBe(MISSING_ART)
    expect(isArtMissing('')).toBe(false)
  })

  it('la tuile est un SVG autonome valide', () => {
    expect(MISSING_ART.startsWith('data:image/svg+xml,')).toBe(true)
    expect(decodeURIComponent(MISSING_ART.slice(19))).toMatch(/^<svg [^>]*viewBox="0 0 120 120"[\s\S]*<\/svg>$/)
  })
})
