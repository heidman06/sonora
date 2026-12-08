import { describe, expect, it, vi } from 'vitest'
import { watchHlsSegment, type SegmentState } from './hlsSkip'

const noWait = () => Promise.resolve()

describe('watchHlsSegment (file iOS)', () => {
  it('titre servi en silence : passe au suivant une seule fois', async () => {
    const onSilence = vi.fn()
    const r = await watchHlsSegment('abc', { fetchState: async () => ({ pret: false, silence: true }), still: () => true, onSilence, wait: noWait })
    expect(r).toBe('silence')
    expect(onSilence).toHaveBeenCalledTimes(1)
  })

  it('titre prêt : rien à faire', async () => {
    const onSilence = vi.fn()
    expect(await watchHlsSegment('abc', { fetchState: async () => ({ pret: true, silence: false }), still: () => true, onSilence, wait: noWait })).toBe('pret')
    expect(onSilence).not.toHaveBeenCalled()
  })

  it('état encore inconnu : réessaie puis détecte le silence', async () => {
    const etats: SegmentState[] = [{ pret: false }, { pret: false }, { silence: true }]
    const fetchState = vi.fn(async () => etats.shift() || null)
    const onSilence = vi.fn()
    expect(await watchHlsSegment('abc', { fetchState, still: () => true, onSilence, wait: noWait })).toBe('silence')
    expect(fetchState).toHaveBeenCalledTimes(3)
  })

  it('l\'utilisateur a changé de titre pendant la requête : ne saute pas', async () => {
    let courant = true
    const onSilence = vi.fn()
    const r = await watchHlsSegment('abc', { fetchState: async () => { courant = false; return { silence: true } }, still: () => courant, onSilence, wait: noWait })
    expect(r).toBe('abandon')
    expect(onSilence).not.toHaveBeenCalled()
  })

  it('serveur sans la route (404 → null) ou réseau coupé : abandonne sans sauter', async () => {
    const onSilence = vi.fn()
    let appels = 0
    const r = await watchHlsSegment('abc', { fetchState: async () => { appels++; if (appels % 2) throw new Error('réseau'); return null }, still: () => true, onSilence, wait: noWait, tries: 4 })
    expect(r).toBe('inconnu')
    expect(appels).toBe(4)
    expect(onSilence).not.toHaveBeenCalled()
  })
})
