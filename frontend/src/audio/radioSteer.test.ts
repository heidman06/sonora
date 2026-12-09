import { describe, expect, it } from 'vitest'
import type { Track } from '../lib/types'
import { ARTIST_SKIP_LIMIT, freshTracks, newRadio, nextSeed, noteFinal, noteLike, reorderUpcoming, steeredQueue } from './radioSteer'

const t = (id: string, artist: string): Track => ({ id, title: id, artist, duration: 200 } as Track)
const ids = (l: Track[]) => l.map((x) => x.id)

describe('radio adaptative', () => {
  it('deux zaps de suite → réorienter ; une écoute entre les deux remet le compteur à zéro', () => {
    const r = newRadio('SEED0000000')
    expect(noteFinal(r, { id: 'a1', artist: 'A' }, 'zap', false)).toBe(false)
    expect(noteFinal(r, { id: 'b1', artist: 'B' }, 'partiel', false)).toBe(false)
    expect(r.streak).toBe(0)
    expect(noteFinal(r, { id: 'c1', artist: 'C' }, 'zap', false)).toBe(false)
    expect(noteFinal(r, { id: 'd1', artist: 'D' }, 'zap', false)).toBe(true)
  })

  it('même artiste zappé deux fois (même pas de suite) → réorienter', () => {
    const r = newRadio('S')
    noteFinal(r, { id: 'a1', artist: ' Artiste ' }, 'zap', false)
    noteFinal(r, { id: 'x', artist: 'Autre' }, 'fini', true)
    expect(noteFinal(r, { id: 'a2', artist: 'artiste' }, 'zap', false)).toBe(true)
    expect(r.skips.artiste).toBe(ARTIST_SKIP_LIMIT)
  })

  it('fin naturelle courte (titre très court) : jamais comptée comme zap', () => {
    const r = newRadio('S')
    expect(noteFinal(r, { id: 'a1', artist: 'A' }, 'zap', true)).toBe(false)
    expect(noteFinal(r, { id: 'a2', artist: 'A' }, 'zap', true)).toBe(false)
    expect(r.skips).toEqual({})
  })

  it('graine suivante : dernier aimé > dernier écouté > graine de départ', () => {
    const r = newRadio('SEED')
    expect(nextSeed(r)).toBe('SEED')
    noteFinal(r, { id: 'ecoute1', artist: 'A' }, 'fini', true)
    expect(nextSeed(r)).toBe('ecoute1')
    noteFinal(r, { id: 'zappe', artist: 'B' }, 'zap', false)
    expect(nextSeed(r)).toBe('ecoute1')
    noteLike(r, 'aime1'); noteLike(r, 'aime2'); noteLike(r, 'aime1')
    expect(r.liked).toEqual(['aime2', 'aime1'])
    expect(nextSeed(r)).toBe('aime1')
    for (let i = 0; i < 20; i++) noteLike(r, 'l' + i)
    expect(r.liked.length).toBe(10)
  })

  it('artistes zappés à répétition : en fin de file et jamais rajoutés', () => {
    const r = newRadio('S')
    r.skips.bof = ARTIST_SKIP_LIMIT
    const up = [t('1', 'Bof'), t('2', 'Bien'), t('3', 'BOF'), t('4', 'Top')]
    expect(ids(reorderUpcoming(up, r))).toEqual(['2', '4', '1', '3'])
    const fresh = [t('2', 'Bien'), t('5', 'Bof'), t('6', 'Neuf'), t('6', 'Neuf'), t('', 'Vide')]
    expect(ids(freshTracks(fresh, up, r))).toEqual(['6'])
  })

  it('réorientation : passé et titre en cours gardés, nouveaux titres ensuite, ancienne suite après', () => {
    const r = newRadio('S')
    r.skips.bof = ARTIST_SKIP_LIMIT
    const queue = [t('p1', 'A'), t('p2', 'B'), t('cur', 'C'), t('u1', 'Bof'), t('u2', 'D'), t('u3', 'E')]
    const fresh = Array.from({ length: 8 }, (_, i) => t('n' + i, 'N' + i)).concat([t('p1', 'A'), t('u2', 'D')])
    const out = steeredQueue(queue, 2, fresh, r)
    expect(ids(out.slice(0, 3))).toEqual(['p1', 'p2', 'cur'])
    expect(ids(out.slice(3, 12))).toEqual(['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'u2'])
    expect(ids(out.slice(12))).toEqual(['u3', 'u1'])
    expect(new Set(ids(out)).size).toBe(out.length)
  })

  it('réorientation sans assez de nouveaux titres : seule la suite est réordonnée', () => {
    const r = newRadio('S')
    r.skips.bof = ARTIST_SKIP_LIMIT
    const queue = [t('cur', 'C'), t('u1', 'Bof'), t('u2', 'D')]
    const out = steeredQueue(queue, 0, [t('n1', 'N')], r)
    expect(ids(out)).toEqual(['cur', 'u2', 'u1'])
  })
})
