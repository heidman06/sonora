import { describe, expect, it } from 'vitest'
import { documentTitleFor, mediaArtwork, wantsSeekButtons } from './mediaMeta'

const BASE = 'https://exemple.test:8443/musique/#/listen'

describe('mediaArtwork', () => {
  it('rend la vignette relative absolue et déclare sa taille réelle', () => {
    expect(mediaArtwork({ id: 'abcdefghijk', title: 'T', thumb: '/api/img/vi/abcdefghijk/mqdefault.jpg' }, BASE)).toEqual([
      { src: 'https://exemple.test:8443/api/img/vi/abcdefghijk/mqdefault.jpg', sizes: '320x180', type: 'image/jpeg' },
    ])
  })

  it('se replie sur le proxy same-origin quand le titre n\'a pas de vignette', () => {
    const [img] = mediaArtwork({ id: 'abcdefghijk', title: 'T' }, BASE)
    expect(img.src).toBe('https://exemple.test:8443/api/img/vi/abcdefghijk/mqdefault.jpg')
  })

  it('garde l\'image d\'un épisode telle quelle, sans taille inventée', () => {
    expect(mediaArtwork({ id: 'ep-1', title: 'E', kind: 'episode', thumb: 'https://cdn.test/show.png' }, BASE)).toEqual([{ src: 'https://cdn.test/show.png' }])
  })

  it('épisode sans image : aucune pochette (pas de vignette YouTube fabriquée)', () => {
    expect(mediaArtwork({ id: 'ep-1', title: 'E', kind: 'episode' }, BASE)).toEqual([])
  })

  it('vidéo supprimée (plus aucune vignette) : icône Sonora de l\'app', () => {
    expect(mediaArtwork({ id: 'abcdefghijk', title: 'T', thumb: '/api/img/vi/abcdefghijk/mqdefault.jpg' }, BASE, true)).toEqual([
      { src: 'https://exemple.test:8443/musique/icon-maskable-512.png', sizes: '512x512', type: 'image/png' },
    ])
  })
})

describe('documentTitleFor', () => {
  it('« Titre · Artiste » pendant l\'écoute, « Sonora » sinon', () => {
    expect(documentTitleFor({ id: 'a', title: 'Fresh', artist: 'Daft Punk' })).toBe('Fresh · Daft Punk')
    expect(documentTitleFor({ id: 'a', title: 'Fresh' })).toBe('Fresh')
    expect(documentTitleFor(null)).toBe('Sonora')
  })
})

describe('wantsSeekButtons', () => {
  it('musique : précédent/suivant (pas de ±10 s) ; épisode : boutons de saut', () => {
    expect(wantsSeekButtons({ id: 'a', title: 'x' })).toBe(false)
    expect(wantsSeekButtons({ id: 'e', title: 'x', kind: 'episode' })).toBe(true)
    expect(wantsSeekButtons(null)).toBe(false)
  })
})
