import { describe, expect, it } from 'vitest'
import { dayLabel, finishedShare, monthLabel, slotLabel } from './recap'
import { mixSubtitle } from './mixes'
import type { MixSeed, MixSummary, Track } from './types'

describe('récap mensuel', () => {
  it('mois en toutes lettres, 3 langues', () => {
    expect(monthLabel('fr', '2026-12')).toBe('Décembre 2026')
    expect(monthLabel('en', '2026-03')).toBe('March 2026')
    expect(monthLabel('es', '2026-01').toLowerCase()).toContain('enero')
    expect(monthLabel('fr', 'n/a')).toBe('n/a')
  })
  it('créneaux traduits, clé inconnue vide', () => {
    expect(slotLabel('fr', 'soir')).not.toBe('')
    expect(slotLabel('en', 'matin')).not.toBe(slotLabel('fr', 'matin'))
    expect(slotLabel('fr', 'inconnu')).toBe('')
    expect(slotLabel('fr', null)).toBe('')
  })
  it('part des écoutes finies : seulement avec assez de mesures', () => {
    expect(finishedShare({ ecoute: { mesures: 9, zaps: 0, finis: 9 } })).toBeNull()
    expect(finishedShare({ ecoute: { mesures: 40, zaps: 5, finis: 30 } })).toBe(75)
  })
  it('jour lisible, date invalide rendue telle quelle', () => {
    expect(dayLabel('fr', '2026-03-04')).toContain('4')
    expect(dayLabel('fr', '2026-03-04').toLowerCase()).toContain('mars')
    expect(dayLabel('fr', 'pas-une-date')).toBe('pas-une-date')
  })
})

describe('« Parce que tu écoutes »', () => {
  const mk = (seeds: MixSeed[]): MixSummary => ({ key: 'k', labelKey: 'mixDeco', seeds, count: 0, cover: [] as string[], tracks: [] as Track[] }) as MixSummary
  it('graines artistes seulement', () => {
    expect(mixSubtitle('fr', mk([{ t: 'artist', v: 'Orbe' }, { t: 'artist', v: 'Nova' }]))).toBe('Parce que tu écoutes Orbe · Nova')
    expect(mixSubtitle('en', mk([{ t: 'artist', v: 'Orbe' }]))).toBe('Because you listen to Orbe')
  })
  it('graines mixtes : formulation d\'avant', () => {
    expect(mixSubtitle('fr', mk([{ t: 'key', v: 'history' }, { t: 'artist', v: 'Orbe' }]))).toMatch(/^d’après /)
  })
})
