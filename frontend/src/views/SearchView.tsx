import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { engine } from '../audio/engine'
import type { UiState } from '../audio/usePlayer'
import type { Lang, PipedItem, Track, PodDiscovery } from '../lib/types'
import { pipedTrack, videoIdOf } from '../lib/api'
import { tr } from '../lib/i18n'
import { navigate } from '../lib/hooks'
import { Icon } from '../components/Icon'
import { Art } from '../components/Art'
import { TrackList } from '../components/TrackList'
import { EmptyState } from '../components/EmptyState'
import { hueOf } from '../components/MixArt'
import type { MenuExtra } from '../components/ActionSheet'
import { usePrefetch } from '../lib/prefetch'
import { paletteFor } from '../lib/palette'
import { catalogueStatique, lireMoodsCache, ecrireMoodsCache } from '../lib/moods'
import type { MoodsResponse } from '../lib/types'

interface Props {
  lang: Lang
  state: UiState
  query: string
  onPlay: (track: Track, queue: Track[], index: number) => void
  onMenu?: (t: Track, extra?: MenuExtra) => void
}

const FILTERS = [
  { key: 'music_songs', label: 'all' },
  { key: 'music_videos', label: 'videos' },
  { key: 'music_albums', label: 'albums' },
  { key: 'music_artists', label: 'artists' },
] as const

const SOURCES: Array<[RegExp, string]> = [
  [/(^|\.)spotify\.com$|^spotify\.link$/, 'Spotify'],
  [/(^|\.)music\.apple\.com$/, 'Apple Music'],
  [/(^|\.)deezer\.com$|^deezer\.page\.link$|^link\.deezer\.com$/, 'Deezer'],
  [/(^|\.)youtube\.com$|^youtu\.be$/, 'YouTube'],
]

// Lien collé (Spotify, Apple Music, Deezer, playlist YouTube) -> import, pas recherche.
export function importSource(text: string): string | null {
  const v = text.trim()
  if (!/^https?:\/\/\S+$/i.test(v)) return null
  let url: URL
  try { url = new URL(v) } catch { return null }
  const host = url.hostname.toLowerCase()
  for (const [re, name] of SOURCES) {
    if (!re.test(host)) continue
    if (name === 'YouTube' && !url.searchParams.get('list')) return null
    return name
  }
  return null
}

function saveRecents(list: string[]) {
  try { localStorage.setItem('sonora.search.recents', JSON.stringify(list)) } catch (e) { /* noop */ }
}

export function SearchView({ lang, state, query, onMenu }: Props) {
  const [text, setText] = useState(query)
  const [filter, setFilter] = useState<string>(() => {
    try { const v = localStorage.getItem('sonora.search.filter'); if (v && FILTERS.some((f) => f.key === v)) return v } catch (e) { /* noop */ }
    return 'music_songs'
  })
  const [recents, setRecents] = useState<string[]>(() => {
    try { const v = JSON.parse(localStorage.getItem('sonora.search.recents') || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 8) : [] } catch (e) { return [] }
  })
  const [items, setItems] = useState<PipedItem[]>([])
  const [tracks, setTracks] = useState<Track[]>([])
  const [nextpage, setNextpage] = useState('')
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  const [scope, setScope] = useState<'music' | 'pod'>('music')
  const [podResults, setPodResults] = useState<PodDiscovery[]>([])
  const [podLoading, setPodLoading] = useState(false)
  const [bestTint, setBestTint] = useState<string | null>(null)
  usePrefetch(tracks)
  useEffect(() => { try { localStorage.setItem('sonora.search.filter', filter) } catch (e) { /* noop */ } }, [filter])
  const pushRecent = (q: string) => {
    setRecents((prev) => {
      const next = [q, ...prev.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 8)
      saveRecents(next)
      return next
    })
  }
  const removeRecent = (q: string) => setRecents((prev) => { const next = prev.filter((x) => x !== q); saveRecents(next); return next })
  const clearRecents = () => { setRecents([]); try { localStorage.removeItem('sonora.search.recents') } catch (e) { /* noop */ } }
  const api = engine.api
  const lancerMood = (q: string) => {
    void api.radio(q, 40).then((ts) => { if (ts.length) void engine.playTrack(ts[0], ts, 0) }).catch(() => {})
  }
  const [perso, setPerso] = useState<MoodsResponse | null>(() => (state.token ? lireMoodsCache(state.user, lang) : null))
  useEffect(() => {
    let alive = true
    if (!state.token) { setPerso(null); return }
    const c = lireMoodsCache(state.user, lang)
    if (c) { setPerso(c); return }
    api.moods(lang).then((r) => { if (alive) { setPerso(r); ecrireMoodsCache(state.user, lang, r) } }).catch(() => {})
    return () => { alive = false }
  }, [state.token, state.user, lang, api])
  // Parcourir : ambiances perso d'abord (score), puis le catalogue ; 7 tuiles + Podcasts.
  const browse = useMemo(() => {
    const out: Array<{ key: string; label: string; q: string }> = []
    const seen = new Set<string>()
    const add = (key: string, label: string, q: string) => { if (!seen.has(q)) { seen.add(q); out.push({ key, label, q }) } }
    if (perso && !perso.cold) {
      perso.moods.filter((m) => (m.score || 0) > 0).sort((a, b) => (b.score || 0) - (a.score || 0)).forEach((m) => add(m.id, tr(lang, m.labelKey), m.q))
      perso.artists.slice(0, 2).forEach((a) => add(a.name, a.name, a.q))
    }
    catalogueStatique(lang).forEach((m) => add(m.id, tr(lang, m.labelKey), m.q))
    return out.slice(0, 7)
  }, [perso, lang])
  const likedIds = useMemo(() => new Set(state.likes.map((t) => t.id)), [state.likes])
  const timer = useRef<number | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const suggestOpen = useRef(false)
  const linkSource = importSource(text)

  useEffect(() => { setText(query); if (!query.trim()) setScope('music') }, [query])

  useEffect(() => {
    setSuggestions([])
    suggestOpen.current = false
    if (!state.token) { setItems([]); setTracks([]); setLoading(false); setPodResults([]); return }
    let alive = true
    if (scope === 'pod') {
      setItems([]); setTracks([]); setError(false)
      setPodLoading(true)
      const req = query.trim() ? api.podSearch(query.trim(), lang) : api.podCurated(lang)
      req.then((r) => { if (alive) { setPodResults(r.results); setPodLoading(false) } }).catch(() => { if (alive) { setPodResults([]); setPodLoading(false) } })
      return () => { alive = false }
    }
    if (!query.trim()) { setItems([]); setTracks([]); setLoading(false); return }
    setLoading(true)
    setError(false)
    api?.search(query, filter).then((data) => {
      if (!alive) return
      const uniq = <T,>(list: T[]) => { const seen = new Set<string>(); return list.filter((x) => { const o = x as { videoId?: string; id?: string; url?: string }; const k = String(o.videoId || o.id || o.url || ''); if (!k || seen.has(k)) return false; seen.add(k); return true }) }
      const items = uniq(data.items || [])
      setItems(items)
      setNextpage(data.nextpage || '')
      setTracks(uniq(items.filter((x) => x.type === 'stream').map(pipedTrack).filter((t) => t.id)))
      setLoading(false)
    }).catch(() => { if (alive) { setLoading(false); setItems([]); setTracks([]); setError(true) } })
    return () => { alive = false }
  }, [query, filter, api, retry, scope, lang])

  const showBest = scope === 'music' && filter === 'music_songs' && !loading && !error && tracks.length > 0 && !!query.trim()
  const best = showBest ? tracks[0] : null
  useEffect(() => {
    setBestTint(null)
    if (!best) return
    let alive = true
    void paletteFor(best.id).then((p) => { if (alive && p) setBestTint('rgb(' + p.c1.join(' ') + ')') }).catch(() => {})
    return () => { alive = false }
  }, [best?.id])

  const submit = (value: string) => {
    const q = value.trim()
    if (!q) return
    if (!state.token) { navigate('#/library'); return }
    if (timer.current) window.clearTimeout(timer.current)
    suggestOpen.current = false
    setSuggestions([])
    ;(document.activeElement as HTMLElement | null)?.blur()
    if (importSource(q)) return
    pushRecent(q)
    navigate('#/search/' + encodeURIComponent(q))
  }

  const onInput = (value: string) => {
    setText(value)
    if (scope === 'pod' || importSource(value)) { setSuggestions([]); suggestOpen.current = false; return }
    if (timer.current) window.clearTimeout(timer.current)
    if (!value.trim()) { suggestOpen.current = false; setSuggestions([]); return }
    suggestOpen.current = true
    timer.current = window.setTimeout(() => {
      const asked = value.trim()
      api?.suggestions(asked).then((list) => {
        if (!suggestOpen.current) return
        if (!inputRef.current || document.activeElement !== inputRef.current) return
        if (inputRef.current.value.trim() !== asked) return
        setSuggestions(list)
      }).catch(() => {})
    }, 250)
  }

  const clearField = () => {
    setText(''); setSuggestions([]); suggestOpen.current = false
    if (query) navigate('#/search')
    inputRef.current?.focus()
  }

  // « Coller » : presse-papiers si le navigateur l'autorise, sinon focus pour un collage manuel.
  const paste = async () => {
    try {
      const v = (await navigator.clipboard.readText()).trim()
      if (!v) { inputRef.current?.focus(); return }
      setText(v)
      if (!importSource(v)) submit(v)
    } catch {
      inputRef.current?.focus()
    }
  }

  const importLink = () => {
    try { sessionStorage.setItem('sonora.shareUrl', text.trim()) } catch (e) { /* noop */ }
    navigate('#/library')
  }

  const loadMore = () => {
    if (!nextpage || !api) return
    api.search(query, filter, nextpage).then((data) => {
      const more = (data.items || []).filter((x) => x.type === 'stream').map(pipedTrack).filter((t) => t.id)
      setTracks((prev) => { const seen = new Set(prev.map((t) => t.id)); return [...prev, ...more.filter((t) => !seen.has(t.id))] })
      setNextpage(data.nextpage || '')
    }).catch(() => {})
  }

  if (!state.token) {
    return (
      <>
        <h1 className="h1">{tr(lang, 'searchTitle')}</h1>
        <p className="sub">{tr(lang, 'searchSubtitle')}</p>
        <EmptyState lang={lang} icon="search" titleKey="searchGuestTitle" hintKey="searchGuestHint" action={{ labelKey: 'signIn', onClick: () => navigate('#/library') }} />
      </>
    )
  }

  const hasQuery = !!query.trim()
  const tint = bestTint ? ({ '--best': bestTint } as CSSProperties) : undefined

  return (
    <>
      <h1 className="h1 search-h1">{tr(lang, 'searchTitle')}</h1>
      {!hasQuery && recents.length === 0 && <p className="sub search-sub">{tr(lang, 'searchHint')}</p>}
      <div className="search-row">
        <div className="searchbar sb-glass">
          <span className="s-ico"><Icon name="search" size={19} /></span>
          <input ref={inputRef} type="search" value={text} placeholder={tr(lang, 'searchFieldPlaceholder')} aria-label={tr(lang, 'searchFieldPlaceholder')} autoComplete="off" enterKeyHint="search"
            onChange={(e) => onInput(e.target.value)}
            onBlur={() => { window.setTimeout(() => { suggestOpen.current = false; setSuggestions([]) }, 160) }}
            onFocus={() => { if (text.trim() && suggestions.length) suggestOpen.current = true }}
            onKeyDown={(e) => { if (e.key === 'Enter') submit(text) }} />
          {text
            ? <button className="sb-clear" type="button" aria-label={tr(lang, 'clearSearch')} onClick={clearField}><Icon name="close" size={15} /></button>
            : <button className="sb-paste lt" type="button" onClick={() => void paste()}><Icon name="link" size={15} />{tr(lang, 'paste')}</button>}
          {suggestions.length > 0 && (
            <div className="segmented" id="suggestions">
              {suggestions.slice(0, 7).map((s) => (
                <button key={s} onClick={() => { setText(s); submit(s) }}><Icon name="search" size={15} />{s}</button>
              ))}
            </div>
          )}
        </div>
      </div>

      {linkSource && (
        <div className="link-card lg">
          <span className="link-ico"><Icon name="link" size={20} /></span>
          <span className="link-txt">
            <b>{tr(lang, 'linkDetected', { source: linkSource })}</b>
            <span>{tr(lang, 'linkHint')}</span>
          </span>
          <button className="btn-primary" type="button" onClick={importLink}>{tr(lang, 'importToLibrary')}</button>
        </div>
      )}

      {hasQuery && !linkSource && (
        <div className="chips filter-row" role="group" aria-label={tr(lang, 'filters')}>
          {FILTERS.map((f) => (
            <button key={f.key} className={'chip' + (scope === 'music' && filter === f.key ? ' on' : '')} aria-pressed={scope === 'music' && filter === f.key}
              onClick={() => { setScope('music'); setFilter(f.key) }}>{tr(lang, f.label)}</button>
          ))}
          <button className={'chip' + (scope === 'pod' ? ' on' : '')} aria-pressed={scope === 'pod'} onClick={() => setScope(scope === 'pod' ? 'music' : 'pod')}><Icon name="mic" size={14} /> {tr(lang, 'podcasts')}</button>
        </div>
      )}

      <div id="results">
        {!hasQuery && !linkSource && scope === 'music' && (
          <>
            {recents.length > 0 && (
              <section className="recent-search">
                <div className="recent-head">
                  <h2 className="section-title">{tr(lang, 'searchRecent')}</h2>
                  <button className="recent-clear" onClick={clearRecents}>{tr(lang, 'clearAll')}</button>
                </div>
                <div className="recent-list">
                  {recents.map((q) => (
                    <div className="recent-row" key={q}>
                      <button className="recent-open" type="button" onClick={() => { setText(q); submit(q) }}>
                        <span className="recent-ico"><Icon name="clock" size={17} /></span><span className="recent-q">{q}</span>
                      </button>
                      <button className="recent-x" type="button" aria-label={tr(lang, 'removeRecent') + ' ' + q} onClick={() => removeRecent(q)}><Icon name="close" size={14} /></button>
                    </div>
                  ))}
                </div>
              </section>
            )}
            <section className="section browse">
              <div className="section-head"><h2 className="section-title">{tr(lang, 'browse')}</h2></div>
              <div className="browse-grid">
                {browse.map((b) => (
                  <button key={b.key} className="browse-tile" type="button" style={{ '--h': hueOf(b.key) } as CSSProperties} onClick={() => lancerMood(b.q)}>
                    <span>{b.label}</span>
                  </button>
                ))}
                <a className="browse-tile" href="#/podcasts" style={{ '--h': 38 } as CSSProperties}>
                  <span>{tr(lang, 'podcasts')}</span><Icon name="mic" size={26} />
                </a>
              </div>
            </section>
          </>
        )}

        {scope === 'music' && loading && hasQuery && <div className="empty">{tr(lang, 'loading')}</div>}
        {scope === 'music' && !loading && hasQuery && error && (
          typeof navigator !== 'undefined' && !navigator.onLine
            ? <EmptyState lang={lang} icon="globeOff" titleKey="searchError" hintKey="offlineHint" action={{ labelKey: 'retry', onClick: () => setRetry((r) => r + 1) }} />
            : <EmptyState lang={lang} icon="globe" titleKey="searchError" action={{ labelKey: 'retry', onClick: () => setRetry((r) => r + 1) }} />
        )}
        {scope === 'music' && !loading && hasQuery && !error && items.length === 0 && <div className="empty">{tr(lang, 'noResults')}</div>}
        {scope === 'pod' && (
          podLoading ? <div className="empty">{tr(lang, 'loading')}</div>
          : podResults.length ? (
            <div className="pod-list" style={{ marginTop: 8 }}>
              {podResults.map((d) => (
                <button className="pod-row" key={d.feedUrl} type="button" onClick={() => { void api.podAddShow(d.feedUrl).then((r) => navigate('#/podshow/' + r.show.id)).catch(() => {}) }}>
                  {d.logo ? <img className="pod-row-art" src={d.logo} alt="" loading="lazy" /> : <span className="pod-row-art pod-row-fallback"><Icon name="note" size={18} /></span>}
                  <span className="pod-row-txt"><b>{d.title}</b><span>{d.author}</span></span>
                  <Icon name="plus" size={16} />
                </button>
              ))}
            </div>
          ) : <div className="empty">{tr(lang, 'podNoResults')}</div>
        )}

        {best && (
          <>
            <div className="sr-top">
              <div className="best lg" style={tint}>
                <span className="eyebrow best-eb">{tr(lang, 'bestResult')}</span>
                <button className="best-open" type="button" onClick={() => void engine.playTrack(best, tracks, 0)}>
                  <Art id={best.id} className="best-art" />
                  <span className="best-name">{best.title}</span>
                  <span className="best-sub">{best.artist || ''}</span>
                </button>
                <span className="best-actions">
                  <button className="pearl best-play" type="button" aria-label={tr(lang, 'play')} onClick={() => void engine.playTrack(best, tracks, 0)}><Icon name="play" size={20} /></button>
                  <button className="lt best-radio" type="button" onClick={() => void engine.startRadio(best.id)}><Icon name="radio" size={16} />{tr(lang, 'startRadio')}</button>
                </span>
              </div>
              <div className="sr-titles">
                <div className="section-head"><h2 className="section-title">{tr(lang, 'all')}</h2></div>
                <TrackList tracks={tracks.slice(0, 4)} queue={tracks} lang={lang} likedIds={likedIds} currentId={state.current?.id ?? null} menu={!!onMenu} onMenu={onMenu} emptyKey="noResults" />
              </div>
            </div>
            {tracks.length > 4 && (
              <section className="section">
                <div className="section-head"><h2 className="section-title">{tr(lang, 'moreTracks')}</h2></div>
                <TrackList tracks={tracks.slice(4)} queue={tracks} offset={4} lang={lang} likedIds={likedIds} currentId={state.current?.id ?? null} menu={!!onMenu} onMenu={onMenu} emptyKey="noResults" />
              </section>
            )}
          </>
        )}

        {scope === 'music' && hasQuery && !best && filter === 'music_videos' && (
          <TrackList tracks={tracks} lang={lang} likedIds={likedIds} currentId={state.current?.id ?? null} menu={!!onMenu} onMenu={onMenu} emptyKey="noResults" />
        )}

        {scope === 'music' && hasQuery && filter === 'music_artists' && (
          <div className="list">
            {items.map((item, index) => {
              const id = (item.url || '').split('/channel/')[1] || ''
              return (
                <button className="track" key={id + index} onClick={() => id && navigate('#/artist/' + id)}>
                  <img className="track-art artist-round" src={item.thumbnail || ''} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.visibility = 'hidden' }} />
                  <div className="track-txt">
                    <div className="track-title">{item.name || item.title}</div>
                    <div className="track-sub">{tr(lang, 'artists')}</div>
                  </div>
                  <Icon name="chev" size={16} />
                </button>
              )
            })}
          </div>
        )}

        {scope === 'music' && hasQuery && filter === 'music_albums' && (
          <div className="pl-grid" style={{ marginTop: 8 }}>
            {items.map((item, index) => {
              const url = item.url || ''
              const id = url.split('list=')[1]?.split('&')[0] || videoIdOf(url)
              return (
                <button className="pl-card" key={String(item.url) + index} onClick={() => id && navigate('#/playlist/' + id)}>
                  <img src={item.thumbnail || ''} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.visibility = 'hidden' }} />
                  <span className="pl-card-shade" />
                  <span className="pl-card-txt">
                    <span className="pl-card-name">{item.name || item.title}</span>
                    <span className="pl-card-count">{item.uploaderName || ''}</span>
                  </span>
                </button>
              )
            })}
          </div>
        )}

        {scope === 'music' && hasQuery && nextpage && (filter === 'music_songs' || filter === 'music_videos') && !loading && (
          <button className="load-more" onClick={loadMore}>{tr(lang, 'loadMore')}</button>
        )}
      </div>
    </>
  )
}
