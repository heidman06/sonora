import { useEffect, useState, type CSSProperties } from 'react'
import { engine } from '../audio/engine'
import type { Lang, Recap } from '../lib/types'
import { tr } from '../lib/i18n'
import { normalizeTrack } from '../lib/api'
import { monthLabel, slotLabel, finishedShare, dayLabel, recapImage } from '../lib/recap'
import { TrackList } from './TrackList'
import { Icon } from './Icon'

interface Props { lang: Lang; likedIds: Set<string>; currentId: string | null }

const box: CSSProperties = { background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 16, padding: '12px 12px' }
const big: CSSProperties = { fontSize: 44, fontWeight: 800, letterSpacing: '-.03em', lineHeight: 1, color: 'var(--accent)', fontVariantNumeric: 'tabular-nums' }
const label: CSSProperties = { marginTop: 4, fontSize: 12, color: 'var(--txt-2)' }
const val: CSSProperties = { fontSize: 15, fontWeight: 750, letterSpacing: '-.01em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }

// Récap du mois : minutes réellement écoutées, artiste du mois, découvertes, série, moment préféré.
export function RecapCard({ lang, likedIds, currentId }: Props) {
  const [month, setMonth] = useState('')
  const [data, setData] = useState<Recap | null>(null)
  const [error, setError] = useState(false)
  const [sharing, setSharing] = useState(false)

  useEffect(() => {
    let alive = true
    setError(false)
    engine.api.recap(month || undefined).then((r) => { if (alive) setData(r) }).catch(() => { if (alive) setError(true) })
    return () => { alive = false }
  }, [month])

  if (error) return null
  if (!data) return <div className="skel" style={{ height: 168, borderRadius: 18, marginTop: 16 }} />

  const share = async () => {
    if (sharing) return
    setSharing(true)
    try {
      const blob = await recapImage(data, lang)
      if (!blob) return
      const file = new File([blob], 'sonora-' + data.month + '.png', { type: 'image/png' })
      const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean }
      if (nav.canShare && nav.canShare({ files: [file] })) {
        try { await navigator.share({ files: [file], title: tr(lang, 'recapShareTitle') }) } catch { /* partage annulé */ }
        return
      }
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url; a.download = file.name
      document.body.appendChild(a); a.click(); a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 5000)
      engine.showToast(tr(lang, 'recapSaved'))
    } finally { setSharing(false) }
  }

  const fin = finishedShare(data)
  const top = data.topArtists[0]
  const months = data.months.slice(0, 6)
  const tracks = data.topTracks.map((t) => normalizeTrack(t as unknown as Record<string, unknown>))

  return (
    <section style={{ marginTop: 16 }} aria-label={tr(lang, 'recapTitle')}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <h2 style={{ fontSize: 18, fontWeight: 750, letterSpacing: '-.02em', margin: 0 }}>{tr(lang, 'recapTitle')} · {monthLabel(lang, data.month)}</h2>
        {data.totals.plays > 0 && (
          <button className="play-all lt" type="button" onClick={() => void share()} aria-busy={sharing}><Icon name="share" size={13} />{tr(lang, 'recapShare')}</button>
        )}
      </div>
      {months.length > 1 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
          {months.map((m) => (
            <button key={m} type="button" className={'chip' + ((month || data.month) === m ? ' on' : '')} onClick={() => setMonth(m)}>{monthLabel(lang, m)}</button>
          ))}
        </div>
      )}
      {data.totals.plays === 0 ? (
        <div className="empty" style={{ padding: '16px 0' }}>{tr(lang, 'recapEmpty')}</div>
      ) : (
        <>
          <div style={{ ...box, marginTop: 12, display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12 }}>
            <div><div style={big}>{data.totals.minutes}</div><div style={label}>{tr(lang, 'recapMinutes')}</div></div>
            {fin !== null && <div style={{ textAlign: 'right' }}><div style={{ ...val, color: 'var(--txt)' }}>{fin} %</div><div style={label}>{tr(lang, 'recapFinished')}</div></div>}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10, marginTop: 10 }}>
            {top && <div style={box}><div style={val}>{top.artist}</div><div style={label}>{tr(lang, 'recapTopArtist')}</div></div>}
            <div style={box}><div style={val}>{data.newArtists}</div><div style={label}>{tr(lang, 'recapNewArtists')}</div></div>
            <div style={box}><div style={val}>{data.streak}</div><div style={label}>{tr(lang, 'recapStreak')}</div></div>
            {data.slot && <div style={box}><div style={val}>{slotLabel(lang, data.slot.key)}</div><div style={label}>{tr(lang, 'recapSlot')}</div></div>}
            {data.bestDay && <div style={{ ...box, gridColumn: '1 / -1' }}><div style={val}>{dayLabel(lang, data.bestDay.date)} · {data.bestDay.minutes} min</div><div style={label}>{tr(lang, 'recapBestDay')}</div></div>}
          </div>
          {tracks.length > 0 && (
            <>
              <h3 style={{ fontSize: 15, fontWeight: 750, margin: '16px 0 6px' }}>{tr(lang, 'recapTopTracks')}</h3>
              <TrackList tracks={tracks} lang={lang} likedIds={likedIds} currentId={currentId} />
            </>
          )}
        </>
      )}
    </section>
  )
}
