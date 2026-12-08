import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Art } from './Art'
import type { UiState } from '../audio/usePlayer'
import { usePlayerSelector } from '../audio/usePlayer'
import { engine } from '../audio/engine'
import { RatePicker } from './RatePicker'
import type { Lang } from '../lib/types'
import { tr } from '../lib/i18n'
import { Icon } from './Icon'
import { LikeBurst } from './LikeBurst'

interface Props {
  state: UiState
  lang: Lang
  onOpen: () => void
  onLyrics: () => void
  onToggle: () => void
  onNext: () => void
  onPrev: () => void
  onSeek: (ratio: number) => void
  onVolume: (value: number) => void
  onQueue: () => void
  onLike: () => void
  onRepeat: () => void
  onShuffle: () => void
  onAdd: () => void
  onDownload: () => void
  fmt: (seconds: number) => string
}

const BARS = 64

// Onde décorative : hauteurs déterministes dérivées de l'id du titre (pas d'analyse audio).
// Deux couches identiques ; la couche « jouée » est découpée par clip-path (--p), donc
// une seule propriété CSS change à chaque tick de lecture.
export function waveHeights(id: string, n = BARS): number[] {
  let s = 0
  for (let i = 0; i < id.length; i++) s = (s * 31 + id.charCodeAt(i)) % 997
  const o = s / 97
  return Array.from({ length: n }, (_, i) => Math.round(5 + Math.min(1.15, Math.abs(Math.sin(i * 0.62 + o) * Math.cos(i * 0.21 + o / 2) + Math.sin(i * 1.7 + o) * 0.35)) * 13))
}

export function DesktopPlayer({ state, lang, onOpen, onLyrics, onToggle, onNext, onPrev, onSeek, onVolume, onQueue, onLike, onRepeat, onShuffle, onAdd, onDownload, fmt }: Props) {
  const [drag, setDrag] = useState<number | null>(null)
  const [more, setMore] = useState(false)
  const [showRate, setShowRate] = useState(false)
  const [hoverSeek, setHoverSeek] = useState(false)
  const lastVol = useRef(1)
  const moreRef = useRef<HTMLDivElement | null>(null)
  const currentTime = usePlayerSelector((s) => s.currentTime)
  const duration = usePlayerSelector((s) => s.duration)
  const volume = usePlayerSelector((s) => s.volume)
  const track = state.current
  const heights = useMemo(() => waveHeights(track?.id || 'sonora'), [track?.id])

  useEffect(() => {
    if (!more) return
    const onDown = (e: PointerEvent) => { if (moreRef.current && !moreRef.current.contains(e.target as Node)) { setMore(false); setShowRate(false) } }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setMore(false); setShowRate(false) } }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey) }
  }, [more])

  if (!track) return null
  const commit = () => { if (drag !== null) { onSeek(drag / 1000); setDrag(null) } }
  const liked = state.likes.some((x) => x.id === track.id)
  const ratio = duration ? Math.min(1, currentTime / duration) : 0
  const shown = drag !== null ? drag / 1000 : ratio
  const hoverCapable = window.matchMedia('(pointer: fine) and (min-width: 1000px)').matches
  const rest = Math.max(0, duration - currentTime)
  const episode = track.kind === 'episode'
  const downloaded = state.downloads.some((d) => d.id === track.id)
  const toggleMute = () => {
    if (volume > 0) { lastVol.current = volume; onVolume(0) } else onVolume(lastVol.current || 1)
  }
  const bars = (played: boolean) => (
    <span className={'dp-wave-bars' + (played ? ' played' : '')} aria-hidden="true">
      {heights.map((h, i) => <i key={i} style={{ '--h': h + 'px', '--k': Math.round((i / BARS) * 60) } as CSSProperties} />)}
    </span>
  )
  return (
    <footer className="desktop-player">
      <div className="dp-left">
        <button className="dp-track" onClick={onOpen}>
          <Art id={episode ? '' : track.id} fallback={episode ? track.thumb : undefined} size="mq" className="dp-art" />
          <span className="dp-meta">
            <span className="dp-title">{track.title || '—'}</span>
            <span className="dp-artist">{track.artist || tr(lang, 'nowPlaying')}</span>
          </span>
        </button>
        {!episode && (
          <button className={'dp-icon' + (liked ? ' on' : '')} aria-label={tr(lang, 'favorites')} aria-pressed={liked} onClick={onLike}>
            <Icon name={liked ? 'heartFill' : 'heart'} size={18} /><LikeBurst active={liked} />
          </button>
        )}
      </div>
      <div className="dp-center">
        <div className="dp-controls">
          {episode
            ? <button className="dp-btn dim" aria-label={tr(lang, 'seekBack')} onClick={() => engine.seekBy(-10)}><Icon name="back10" size={17} /></button>
            : <button className={'dp-btn dim' + (state.shuffle ? ' on' : '')} aria-label={tr(lang, 'shuffle')} aria-pressed={state.shuffle} onClick={onShuffle}><Icon name="shuffle" size={17} /></button>}
          <button className="dp-btn" aria-label={tr(lang, 'prev')} onClick={onPrev}><Icon name="prev" size={19} /></button>
          <button className={'dp-play morph' + (state.playing ? ' on' : '')} aria-label={state.playing ? tr(lang, 'pause') : tr(lang, 'play')} onClick={onToggle}>
            <Icon name="play" size={20} className="i-play" />
            <Icon name="pause" size={20} className="i-pause" />
          </button>
          <button className="dp-btn" aria-label={tr(lang, 'next')} onClick={onNext}><Icon name="next" size={19} /></button>
          {episode
            ? <button className="dp-btn dim" aria-label={tr(lang, 'seekFwd')} onClick={() => engine.seekBy(10)}><Icon name="fwd10" size={17} /></button>
            : <button className={'dp-btn dim' + (state.repeat !== 'off' ? ' on' : '')} aria-label={tr(lang, 'repeat')} aria-pressed={state.repeat !== 'off'} onClick={onRepeat}><Icon name={state.repeat === 'one' ? 'repeat1' : 'repeat'} size={17} /></button>}
        </div>
        <div className="dp-seek" onPointerEnter={hoverCapable ? () => setHoverSeek(true) : undefined} onPointerLeave={hoverCapable ? () => setHoverSeek(false) : undefined}>
          <span>{fmt(drag !== null ? shown * duration : currentTime)}</span>
          <div className="dp-wave" style={{ '--p': (shown * 100).toFixed(2) + '%' } as CSSProperties}>
            {bars(false)}
            {bars(true)}
            <input type="range" min={0} max={1000} value={Math.round(shown * 1000)} aria-label={tr(lang, 'progression')}
              aria-valuetext={fmt(currentTime) + ' / ' + fmt(duration) + ' · ' + tr(lang, 'remaining') + ' ' + fmt(rest)}
              onChange={(e) => setDrag(Number(e.target.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
          </div>
          <span>{hoverSeek ? '−' + fmt(rest) : fmt(duration)}</span>
        </div>
      </div>
      <div className="dp-tools">
        {!episode && <button className="dp-icon" aria-label={tr(lang, 'lyrics')} onClick={onLyrics}><Icon name="note" size={18} /></button>}
        <button className="dp-icon" aria-label={tr(lang, 'queue')} onClick={onQueue}><Icon name="queue" size={18} /></button>
        <div className="dp-more" ref={moreRef}>
          <button className={'dp-icon' + (more || state.rate !== 1 ? ' on' : '')} aria-label={tr(lang, 'menu')} aria-expanded={more} onClick={() => { setMore((v) => !v); setShowRate(false) }}><Icon name="dots" size={18} /></button>
          {more && (
            <div className="dp-pop lg" role="menu">
              {!episode && <button className="dp-pop-row" role="menuitem" onClick={() => { setMore(false); onAdd() }}><Icon name="plus" size={17} />{tr(lang, 'addToPlaylist')}</button>}
              <button className="dp-pop-row" role="menuitem" disabled={!!state.downloading[track.id] || downloaded} onClick={() => { onDownload(); setMore(false) }}>
                <Icon name={downloaded ? 'check' : 'download'} size={17} />{downloaded ? tr(lang, 'downloaded') : tr(lang, 'download')}
              </button>
              <button className="dp-pop-row" role="menuitem" aria-expanded={showRate} onClick={() => setShowRate((v) => !v)}><Icon name="gauge" size={17} />{tr(lang, 'rate')} · {state.rate}×</button>
              {showRate && <RatePicker lang={lang} rate={state.rate} hidden={state.hls} episode={episode} onPick={(r) => engine.setRate(r)} />}
            </div>
          )}
        </div>
        <div className="dp-vol">
          <button className="dp-icon" aria-label={volume === 0 ? tr(lang, 'unmute') : tr(lang, 'mute')} onClick={toggleMute}><Icon name={volume === 0 ? 'volumeOff' : 'volume'} size={18} /></button>
          <input type="range" min={0} max={100} value={Math.round(volume * 100)} aria-label={tr(lang, 'volume')}
            style={{ '--fill': (volume * 100) + '%' } as CSSProperties}
            onChange={(e) => onVolume(Number(e.target.value) / 100)} />
        </div>
      </div>
    </footer>
  )
}
