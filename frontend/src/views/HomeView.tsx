import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { engine } from '../audio/engine'
import type { UiState } from '../audio/usePlayer'
import type { Lang, MixSummary, Mood, MoodArtist, Track } from '../lib/types'
import { catalogueStatique, splitChips, lireMoodsCache, ecrireMoodsCache, peutEcrireMoods } from '../lib/moods'
import { lireMixesMem, lireMixesCache, majMixesMem, ecrireMixesCache, peutEcrireMixes, mixLabel, mixSubtitle, coquillesCold, qCoquille } from '../lib/mixes'
import { MixArt, hueOf } from '../components/MixArt'
import type { MenuExtra } from '../components/ActionSheet'
import { storage, userKey } from '../lib/storage'
import { tr, hello, dateLabel } from '../lib/i18n'
import { navigate } from '../lib/hooks'
import { artOf } from '../lib/img'
import { Icon } from '../components/Icon'
import { Art } from '../components/Art'

interface Props {
  lang: Lang
  state: UiState
  onPlay: (track: Track, queue: Track[], index: number) => void
  onMenu?: (track: Track, extra?: MenuExtra) => void
}

const SEED_KEYS: Record<string, string> = { 'tes favoris': 'seedFavorites', 'ton historique': 'seedHistory', 'tes playlists': 'seedPlaylists' }

function dedupTracks(list: Track[]): Track[] {
  const vus = new Set<string>()
  const out: Track[] = []
  for (const t of list) { if (!t || vus.has(t.id)) continue; vus.add(t.id); out.push(t) }
  return out
}

function TrackCard({ track, onPlay }: { track: Track; onPlay: () => void }) {
  return (
    <button className="card" onClick={onPlay}>
      <div className="card-art-wrap">
        <Art id={track.id} className="card-art" />
        <span className="card-play"><Icon name="play" size={15} /></span>
      </div>
      <div className="card-title">{track.title}</div>
      <div className="card-sub">{track.artist || ''}</div>
    </button>
  )
}

interface Quick {
  key: string
  label: string
  sub: string
  icon?: string
  tone?: string
  cover?: string
  playable?: boolean
  go: () => void
}

export function HomeView({ lang, state, onPlay, onMenu }: Props) {
  const [mixes, setMixes] = useState<MixSummary[]>(() => (lireMixesMem(state.user) || lireMixesCache(state.user) || coquillesCold()).mixes)
  const [mixesLoading, setMixesLoading] = useState(!(lireMixesMem(state.user) || lireMixesCache(state.user)) && !!state.token)
  const [recos, setRecos] = useState<Track[]>([])
  const [recent, setRecent] = useState<Track[]>([])
  const [loading, setLoading] = useState(true)
  const [moods, setMoods] = useState<Mood[]>(() => catalogueStatique(lang))
  const [artists, setArtists] = useState<MoodArtist[]>([])
  const [moodsLoading, setMoodsLoading] = useState(false)
  const [launching, setLaunching] = useState('')
  const api = engine.api

  useEffect(() => {
    let alive = true
    setLoading(true)
    const localRecent = storage.get<Track[]>(userKey(state.user, 'recent'), [])
    setRecent(dedupTracks(localRecent).slice(0, 14))
    if (!state.token) { setRecos([]); setLoading(false); return }
    Promise.all([
      api?.recos(16).catch(() => []) ?? Promise.resolve([]),
      api?.history(20).catch(() => []) ?? Promise.resolve([]),
    ]).then(([recoList, hist]) => {
      if (!alive) return
      setRecos(recoList)
      if (hist.length) setRecent(dedupTracks(hist).slice(0, 14))
      setLoading(false)
    }).catch(() => alive && setLoading(false))
    return () => { alive = false }
  }, [state.token, state.user, api])

  // Effet mixes SEPARE (design mixes C21) : cache rendu immediat, SWR, sans lang.
  useEffect(() => {
    let alive = true
    const capture = { user: state.user }
    if (!state.token) { setMixes(coquillesCold().mixes); setMixesLoading(false); return }
    const mem = lireMixesMem(state.user) || lireMixesCache(state.user)
    if (mem) { setMixes(mem.mixes); setMixesLoading(false) } else { setMixesLoading(true) }
    api?.mixes2().then((r) => {
      if (!alive || !peutEcrireMixes(capture, { user: state.user })) return
      setMixes(r.mixes)
      setMixesLoading(false)
      majMixesMem(capture.user, r)
      ecrireMixesCache(capture.user, r)
    }).catch(() => {
      if (!alive) return
      setMixesLoading(false)
      if (!mem) setMixes(coquillesCold().mixes)
    })
    return () => { alive = false }
  }, [state.token, state.user, api])

  // Effet moods SEPARE de l'effet mixes/recos : un switch de langue ne refetch
  // que /moods et ne reflashe pas la page (design moods rev.2 C9).
  useEffect(() => {
    let alive = true
    const capture = { user: state.user, lang }
    if (!state.token) { setMoods(catalogueStatique(lang)); setArtists([]); setMoodsLoading(false); return }
    const cached = lireMoodsCache(state.user, lang)
    if (cached) { setMoods(cached.moods); setArtists(cached.artists); setMoodsLoading(false) } else { setMoodsLoading(true) }
    api?.moods(lang).then((resp) => {
      if (!alive || !peutEcrireMoods(capture, { user: state.user, lang })) return
      setMoods(resp.moods)
      setArtists(resp.artists)
      setMoodsLoading(false)
      ecrireMoodsCache(capture.user, capture.lang, resp)
    }).catch(() => {
      if (!alive) return
      setMoodsLoading(false)
      if (!cached) { setMoods(catalogueStatique(lang)); setArtists([]) }
    })
    return () => { alive = false }
  }, [state.token, state.user, api, lang])

  const { head } = splitChips(moods, artists)
  // Les chips d'ambiance ouvrent un mix de top titres (pas une recherche).
  const lancerMix = (key: string, q: string) => {
    if (!api) return
    setLaunching(key)
    void api.radio(q, 40).then((ts) => { if (ts.length) onPlay(ts[0], ts, 0) }).catch(() => {}).finally(() => setLaunching(''))
  }

  const seeds = useMemo(() => {
    const list: string[] = []
    for (const item of recos) if (item.seed && !list.includes(item.seed)) list.push(item.seed)
    return list.slice(0, 3)
  }, [recos])

  const playMix = (mix: MixSummary) => {
    if (mix.tracks?.length) { onPlay(mix.tracks[0], mix.tracks, 0); return }
    if (mix.moodId) void api?.radio(qCoquille(lang, mix.moodId), 40).then((ts) => { if (ts.length) onPlay(ts[0], ts, 0) }).catch(() => {})
  }

  const playRadioMix = () => {
    if (!state.token) { navigate('#/library'); return }
    api?.mix(30).then((tracks) => {
      if (tracks.length) onPlay(tracks[0], tracks, 0)
    }).catch(() => {})
  }

  const dismiss = (track: Track) => {
    setRecos((items) => items.filter((x) => x.id !== track.id))
    api?.feedback(track.id, 'dismiss').catch(() => {})
  }
  const dismissExtra: MenuExtra = { key: 'notInterested', icon: 'close', run: dismiss }

  // Accès rapide : 6 raccourcis construits uniquement à partir de données réelles du compte.
  const quick = useMemo<Quick[]>(() => {
    if (!state.token) return []
    const out: Quick[] = []
    out.push({ key: 'liked', label: tr(lang, 'likedShort'), sub: state.likes.length + ' ' + tr(lang, 'tracks'), icon: 'heartFill', tone: 'rose', go: () => navigate('#/liked') })
    const realMixes = mixes.filter((m) => m.tracks?.length)
    const boucle = realMixes.find((m) => m.labelKey === 'mixBoucle')
    const firstMix = realMixes.find((m) => m !== boucle)
    if (firstMix) out.push({ key: 'mix-' + firstMix.key, label: mixLabel(lang, firstMix), sub: mixSubtitle(lang, firstMix), cover: firstMix.cover?.[0] || firstMix.tracks[0]?.id, playable: true, go: () => playMix(firstMix) })
    const pl = state.playlists[0]
    if (pl) out.push({ key: 'pl-' + pl.id, label: pl.name, sub: pl.count + ' ' + tr(lang, 'tracks'), cover: pl.cover?.[0], go: () => navigate('#/playlist/' + pl.id) })
    const second = boucle || realMixes.find((m) => m !== firstMix)
    if (second) out.push({ key: 'mix-' + second.key, label: mixLabel(lang, second), sub: mixSubtitle(lang, second), cover: second.cover?.[0] || second.tracks[0]?.id, playable: true, go: () => playMix(second) })
    out.push({ key: 'offline', label: tr(lang, 'offlineTile'), sub: state.downloads.length + ' ' + tr(lang, 'tracks'), icon: 'check', tone: 'green', go: () => navigate('#/library/dl') })
    out.push({ key: 'podnew', label: tr(lang, 'podNew'), sub: tr(lang, 'podcasts'), icon: 'mic', tone: 'amber', go: () => navigate('#/podnew') })
    for (const extra of state.playlists.slice(1)) {
      if (out.length >= 6) break
      out.splice(out.length - 2, 0, { key: 'pl-' + extra.id, label: extra.name, sub: extra.count + ' ' + tr(lang, 'tracks'), cover: extra.cover?.[0], go: () => navigate('#/playlist/' + extra.id) })
    }
    return out.slice(0, 6)
  }, [state.token, state.likes.length, state.downloads.length, state.playlists, mixes, lang])

  return (
    <>
      <div className="home-hero">
        <div className="eyebrow">{dateLabel(lang)}</div>
        <h1 className="h1">{hello(lang)}</h1>
      </div>

      {quick.length > 0 && (
        <div className="quick-grid">
          {quick.map((q) => (
            <button key={q.key} className="qt lt" type="button" onClick={q.go}>
              {q.cover
                ? <img className="qt-art" src={artOf(q.cover, 'mq')} alt="" loading="lazy" />
                : <span className={'qt-art qt-ico tone-' + (q.tone || 'rose')}><Icon name={q.icon || 'note'} size={20} /></span>}
              <span className="qt-txt"><b>{q.label}</b><span>{q.sub}</span></span>
              {q.playable && <span className="qt-play pearl" aria-hidden="true"><Icon name="play" size={14} /></span>}
            </button>
          ))}
        </div>
      )}

      <div className="chips mood-row">
        {moodsLoading ? Array.from({ length: 6 }, (_, i) => <span key={i} className="chip-skel skel" />) : head.map((item) => {
          const isMood = 'labelKey' in item
          const key = isMood ? item.id : 'a-' + item.name
          const dot = { '--dot': 'hsl(' + hueOf(isMood ? item.id : item.name) + ' 85% 62%)' } as CSSProperties
          return (
            <button className={'chip' + (launching === key ? ' on' : '')} key={key} style={dot} aria-busy={launching === key}
              aria-label={isMood ? undefined : tr(lang, 'becauseYouLike') + ' ' + item.name}
              onClick={() => lancerMix(key, item.q)}>
              <span className="chip-dot" aria-hidden="true" />{isMood ? tr(lang, item.labelKey) : item.name}
            </button>
          )
        })}
      </div>

      <section className="section">
        <div className="section-head"><h2 className="section-title">{tr(lang, 'yourMixes')}</h2>{state.token && <a className="section-link" href="#/mixes">{tr(lang, 'seeAll')}</a>}</div>
        {!state.token ? (
          <div className="mixes-guest">
            <div className="mixes-guest-txt">
              <b>{tr(lang, 'mixesGuestTitle')}</b>
              <span>{tr(lang, 'mixesGuestHint')}</span>
            </div>
            <a className="btn-primary" href="#/library">{tr(lang, 'signIn')}</a>
          </div>
        ) : (
          <div className="row-scroll">
            {mixesLoading && Array.from({ length: 4 }, (_, i) => <div key={i} className="skel" style={{ width: 152, height: 152, borderRadius: 18 }} />)}
            {!mixesLoading && !mixes.length && <div className="empty" style={{ padding: '18px 0', opacity: 0.6, fontSize: 13 }}>{tr(lang, 'mixesEmpty')}</div>}
            {mixes.slice(0, 12).map((mix) => (
              <button className="card mix-card" key={mix.key} onClick={() => playMix(mix)}>
                <div className="card-art-wrap">
                  <MixArt cover={mix.cover} moodId={mix.moodId} />
                  <span className="card-play"><Icon name="play" size={15} /></span>
                </div>
                <div className="card-title">{mixLabel(lang, mix)}</div>
                <div className="card-sub">{mixSubtitle(lang, mix)}</div>
              </button>
            ))}
          </div>
        )}
      </section>

      {state.token && (
        <section className="section">
          <div className="section-head">
            <h2 className="section-title">{tr(lang, 'forYou')}</h2>
            <span className="sec-actions">
              <button className="section-link" onClick={playRadioMix}>✨ {tr(lang, 'mix')}</button>
              {recos.length > 0 && <button className="play-all lt" onClick={() => onPlay(recos[0], recos, 0)}><Icon name="play" size={13} />{tr(lang, 'playAll')}</button>}
            </span>
          </div>
          {seeds.length > 0 && <p className="fy-seeds">{tr(lang, 'basedOn')}{seeds.map((s) => (SEED_KEYS[s] ? tr(lang, SEED_KEYS[s]) : s)).join(' · ')}</p>}
          {loading && <div className="reco-list">{Array.from({ length: 4 }, (_, i) => <div key={i} className="skel" style={{ height: 60, borderRadius: 16 }} />)}</div>}
          {!loading && !recos.length && <div className="empty" style={{ padding: '18px 0', opacity: 0.6, fontSize: 13 }}>{tr(lang, 'forYouEmpty')}</div>}
          {!loading && recos.length > 0 && (
            <div className="reco-list">
              {recos.map((track, i) => (
                <div className={'reco' + (state.current?.id === track.id ? ' is-current' : '')} key={track.id}>
                  <button className="reco-main" type="button" onClick={() => onPlay(track, recos, i)}>
                    <Art id={track.id} className="reco-art" />
                    <span className="reco-txt"><b>{track.title}</b><span>{track.artist || ''}</span></span>
                  </button>
                  {onMenu
                    ? <button className="tmenu" type="button" aria-label={tr(lang, 'menu')} onClick={() => onMenu(track, dismissExtra)}><Icon name="dots" size={16} /></button>
                    : <button className="tmenu" type="button" aria-label={tr(lang, 'notInterested')} onClick={() => dismiss(track)}><Icon name="close" size={15} /></button>}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {recent.length > 0 && (
        <section className="section">
          <div className="section-head"><h2 className="section-title">{tr(lang, 'recent')}</h2></div>
          <div className="row-scroll">
            {recent.map((track, index) => (
              <TrackCard key={track.id + index} track={track} onPlay={() => onPlay(track, recent, index)} />
            ))}
          </div>
        </section>
      )}

      {!state.token && (
        <section className="section">
          <div className="login-card">
            <h3>{tr(lang, 'signInTitle')}</h3>
            <p>{tr(lang, 'signInBody')}</p>
            <a className="btn-primary" href="#/library">{tr(lang, 'signIn')}</a>
          </div>
        </section>
      )}
    </>
  )
}
