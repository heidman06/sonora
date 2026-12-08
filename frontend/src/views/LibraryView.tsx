import { useEffect, useRef, useState } from 'react'
import type { UiState } from '../audio/usePlayer'
import type { Lang, PlaylistSummary, Track } from '../lib/types'
import { tr } from '../lib/i18n'
import { navigate, useScrollMemory } from '../lib/hooks'
import { storage } from '../lib/storage'
import { Icon } from '../components/Icon'
import { Art } from '../components/Art'
import { TrackList } from '../components/TrackList'
import { usePrefetch } from '../lib/prefetch'
import { EmptyState } from '../components/EmptyState'
import { ConfirmDialog } from '../components/ConfirmDialog'
import type { MenuExtra } from '../components/ActionSheet'
import { ApiError } from '../lib/api'
import { engine } from '../audio/engine'

interface Props {
  lang: Lang
  state: UiState
  filter?: string
  onPlay: (track: Track, queue: Track[], index: number) => void
  onLike: (track: Track) => void
  onDeletePlaylist: (id: number) => void
  onMenu?: (t: Track, extra?: MenuExtra) => void
}

type Mode = 'login' | 'register'
type Filter = 'all' | 'playlists' | 'liked' | 'dl' | 'pod'
const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: 'all', label: 'everything' },
  { key: 'playlists', label: 'playlistsChip' },
  { key: 'liked', label: 'likedShort' },
  { key: 'dl', label: 'downloadedChip' },
  { key: 'pod', label: 'podcasts' },
]

// Taille locale (« 1,9 Go » / « 1.9 GB ») via Intl, sans clés de traduction.
function sizeLabel(bytes: number, lang: Lang): string {
  if (!bytes) return ''
  const giga = bytes >= 1e9
  try {
    return new Intl.NumberFormat(lang, { style: 'unit', unit: giga ? 'gigabyte' : 'megabyte', unitDisplay: 'short', maximumFractionDigits: 1 }).format(giga ? bytes / 1e9 : bytes / 1e6)
  } catch { return '' }
}

export function LibraryView({ lang, state, filter, onPlay, onDeletePlaylist, onMenu }: Props) {
  useScrollMemory('library')
  usePrefetch(state.likes)
  usePrefetch(state.downloads)
  const f: Filter = FILTERS.some((x) => x.key === filter) ? (filter as Filter) : 'all'
  const [mode, setMode] = useState<Mode>('login')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [inviteCode, setInviteCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmDel, setConfirmDel] = useState<{ id: number; name: string } | null>(null)
  const [menuFor, setMenuFor] = useState<PlaylistSummary | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [shareUrl, setShareUrl] = useState('')
  const [plFilter, setPlFilter] = useState('')
  const [plSort, setPlSort] = useState<'recent' | 'name'>('recent')
  const [grid, setGrid] = useState<boolean>(() => storage.get('lib.grid', true))
  useEffect(() => { storage.set('lib.grid', grid) }, [grid])

  useEffect(() => {
    if (state.token) void engine.refreshLibrary()
  }, [state.token])
  useEffect(() => {
    try {
      const u = sessionStorage.getItem('sonora.shareUrl')
      if (!u) return
      sessionStorage.removeItem('sonora.shareUrl')
      setShareUrl(u)
      setImportOpen(true)
    } catch (e) { /* noop */ }
  }, [])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!username.trim() || !password) { setError(tr(lang, 'fillFields')); return }
    setBusy(true); setError('')
    try {
      if (mode === 'login') await engine.login(username.trim(), password)
      else await engine.register(username.trim(), password, inviteCode.trim() || undefined)
      setUsername(''); setPassword(''); setInviteCode('')
    } catch (err) {
      setError(authMessage(err, lang))
    } finally { setBusy(false) }
  }

  if (!state.token) {
    return (
      <>
        <h1 className="h1">{tr(lang, 'library')}</h1>
        <p className="sub">{tr(lang, 'noSession')}</p>
        <div className="login-card">
          <h3>{mode === 'login' ? tr(lang, 'signIn') : tr(lang, 'createAccount')}</h3>
          <p>{tr(lang, 'signInBody')}</p>
          <form onSubmit={submit}>
            <div className="field"><input value={username} placeholder={tr(lang, 'username')} autoCapitalize="none" autoComplete="username" onChange={(e) => setUsername(e.target.value)} /></div>
            <div className="field"><input value={password} type="password" placeholder={tr(lang, 'password')} autoComplete="current-password" onChange={(e) => setPassword(e.target.value)} /></div>
            {mode === 'register' && <div className="field"><input value={inviteCode} placeholder={tr(lang, 'inviteCode')} autoComplete="off" onChange={(e) => setInviteCode(e.target.value)} /></div>}
            {mode === 'register' && <p className="sub" style={{ margin: '-4px 0 10px', fontSize: 12 }}>{tr(lang, 'inviteCodeHint')}</p>}
            <button className="btn-wide" type="submit" disabled={busy}>{busy ? tr(lang, 'loggingIn') : mode === 'login' ? tr(lang, 'signIn') : tr(lang, 'createAccount')}</button>
            <button type="button" className="reg-link" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError('') }}>
              {mode === 'login' ? tr(lang, 'createAccount') : tr(lang, 'signIn')}
            </button>
            {error && <div className="form-err">{error}</div>}
          </form>
        </div>
        <div className="setting-row">
          <b>{tr(lang, 'language')}</b>
          <div className="seg-lang">
            {(['fr', 'en', 'es'] as const).map((value) => (
              <button key={value} className={state.lang === value ? 'on' : ''} onClick={() => engine.setLang(value)}>{value.toUpperCase()}</button>
            ))}
          </div>
        </div>
      </>
    )
  }

  const likedIds = new Set(state.likes.map((t) => t.id))
  const dlBytes = state.downloads.reduce((n, d) => n + (d.blob?.size || 0), 0)
  const playlistsAffichees = state.playlists
    .filter((p) => !plFilter.trim() || p.name.toLowerCase().includes(plFilter.trim().toLowerCase()))
    .slice()
    .sort((a, b) => (plSort === 'name' ? a.name.localeCompare(b.name) : 0))
  const go = (key: Filter) => navigate(key === 'all' ? '#/library' : '#/library/' + key)

  return (
    <>
      <div className="lib-head">
        <h1 className="h1">{tr(lang, 'library')}</h1>
        <div className="lib-head-actions">
          <button className="lib-act lt" type="button" aria-label={tr(lang, 'importLink')} onClick={() => setImportOpen(true)}><Icon name="link" size={18} /><span>{tr(lang, 'importLink')}</span></button>
          <button className="lib-act lib-new" type="button" aria-label={tr(lang, 'createPlaylistTitle')} onClick={() => setCreateOpen(true)}><Icon name="plus" size={18} /><span>{tr(lang, 'createPlaylistTitle')}</span></button>
        </div>
      </div>

      <div className="chips lib-filters" role="group" aria-label={tr(lang, 'filters')}>
        {FILTERS.map((x) => (
          <button key={x.key} className={'chip' + (f === x.key ? ' on' : '')} aria-pressed={f === x.key} onClick={() => go(x.key)}>{tr(lang, x.label)}</button>
        ))}
      </div>

      {(state.stale.playlists || state.stale.likes) && <div className="offline-note" role="status">{tr(lang, 'offlineBanner')}</div>}

      {f === 'all' && (
        <div className="lib-pins">
          <div className="pin lg tone-rose" role="link" tabIndex={0} onClick={() => navigate('#/liked')} onKeyDown={(e) => { if (e.key === 'Enter') navigate('#/liked') }}>
            <span className="pin-ico"><Icon name="heartFill" size={22} /></span>
            <span className="pin-txt"><b>{tr(lang, 'likedShort')}</b><span>{state.likes.length} {tr(lang, 'tracks')}</span></span>
            {state.likes.length > 0 && <button className="pearl pin-play" type="button" aria-label={tr(lang, 'play')} onClick={(e) => { e.stopPropagation(); onPlay(state.likes[0], state.likes, 0) }}><Icon name="play" size={16} /></button>}
          </div>
          <div className="pin lg tone-green" role="link" tabIndex={0} onClick={() => go('dl')} onKeyDown={(e) => { if (e.key === 'Enter') go('dl') }}>
            <span className="pin-ico"><Icon name="check" size={22} /></span>
            <span className="pin-txt"><b>{tr(lang, 'offlineTile')}</b><span>{state.downloads.length} {tr(lang, 'tracks')}{dlBytes ? ' · ' + sizeLabel(dlBytes, lang) : ''}</span></span>
          </div>
          <nav className="autos lt" aria-label={tr(lang, 'autoLists')}>
            <span className="autos-title">{tr(lang, 'autoLists')}</span>
            <a href="#/smart/top"><Icon name="spark" size={15} />{tr(lang, 'smartTop')}</a>
            <a href="#/smart/recent"><Icon name="clock" size={15} />{tr(lang, 'smartRecent')}</a>
            <a href="#/smart/never"><Icon name="note" size={15} />{tr(lang, 'smartNever')}</a>
            <a href="#/stats"><Icon name="gauge" size={15} />{tr(lang, 'statsTitle')}</a>
          </nav>
        </div>
      )}

      {(f === 'all' || f === 'playlists') && (
        <section className="lib-sec">
          <div className="lib-sec-head">
            <h2 className="lib-sec-title">{tr(lang, 'playlistsChip')} <span className="lib-count">{state.playlists.length}</span></h2>
            <div className="lib-tools">
              <label className="lib-filter-wrap lt">
                <Icon name="search" size={15} />
                <input className="lib-filter" value={plFilter} placeholder={tr(lang, 'filterPlaylists')} aria-label={tr(lang, 'filterPlaylists')} onChange={(e) => setPlFilter(e.target.value)} />
              </label>
              <button className="lib-sort lt" type="button" aria-label={tr(lang, 'sortBy')} onClick={() => setPlSort(plSort === 'name' ? 'recent' : 'name')}>
                <Icon name="sort" size={15} /><span>{tr(lang, plSort === 'name' ? 'sortName' : 'sortRecent')}</span>
              </button>
              <div className="seg-view lt" role="group" aria-label={tr(lang, 'view')}>
                <button type="button" className={grid ? 'on' : ''} aria-pressed={grid} aria-label={tr(lang, 'viewGrid')} onClick={() => setGrid(true)}><Icon name="grid" size={15} /></button>
                <button type="button" className={!grid ? 'on' : ''} aria-pressed={!grid} aria-label={tr(lang, 'viewList')} onClick={() => setGrid(false)}><Icon name="rows" size={15} /></button>
              </div>
            </div>
          </div>
          {!playlistsAffichees.length && <EmptyState lang={lang} icon="library" titleKey={plFilter ? 'noResults' : 'noPlaylists'} hintKey="noPlaylistsHint" />}
          {playlistsAffichees.length > 0 && (grid ? (
            <div className="pl-tiles">
              {playlistsAffichees.map((p) => (
                <div className="pl-tile" key={p.id}>
                  <button className="pl-tile-open" type="button" onClick={() => navigate('#/playlist/' + p.id)}>
                    <span className="pl-tile-art"><Art id={p.cover?.[0]} /></span>
                    <span className="pl-tile-name">{p.name}</span>
                    <span className="pl-tile-sub">{p.count} {tr(lang, 'tracks')}</span>
                  </button>
                  <button className="pl-more lg" type="button" aria-label={tr(lang, 'menu') + ' · ' + p.name} onClick={() => setMenuFor(p)}><Icon name="dots" size={16} /></button>
                </div>
              ))}
            </div>
          ) : (
            <div className="pl-rows">
              {playlistsAffichees.map((p) => (
                <div className="pl-row" key={p.id}>
                  <button className="pl-row-open" type="button" onClick={() => navigate('#/playlist/' + p.id)}>
                    <Art id={p.cover?.[0]} size="mq" className="pl-row-art" />
                    <span className="pl-row-txt"><b>{p.name}</b><span>{tr(lang, 'playlistsChip')} · {p.count} {tr(lang, 'tracks')}</span></span>
                  </button>
                  <button className="tmenu" type="button" aria-label={tr(lang, 'menu') + ' · ' + p.name} onClick={() => setMenuFor(p)}><Icon name="dots" size={16} /></button>
                </div>
              ))}
            </div>
          ))}
        </section>
      )}

      {f === 'liked' && (
        <section className="lib-sec">
          <div className="lib-sec-head">
            <h2 className="lib-sec-title">{tr(lang, 'likedShort')} <span className="lib-count">{state.likes.length}</span></h2>
            <a className="section-link" href="#/liked">{tr(lang, 'seeAll')}</a>
          </div>
          <TrackList tracks={state.likes} lang={lang} likedIds={likedIds} currentId={state.current?.id ?? null} memoryKey="library.likes" menu={!!onMenu} onMenu={onMenu} emptyKey="noFavorites" />
        </section>
      )}

      {f === 'dl' && (
        <section className="lib-sec">
          <div className="lib-sec-head">
            <h2 className="lib-sec-title">{tr(lang, 'downloads')} <span className="lib-count">{state.downloads.length}{dlBytes ? ' · ' + sizeLabel(dlBytes, lang) : ''}</span></h2>
          </div>
          {state.downloads.some((d) => d.missing) && <p className="sub" style={{ marginBottom: 8 }}>{tr(lang, 'dlMissing')}</p>}
          <TrackList tracks={state.downloads} lang={lang} likedIds={likedIds} currentId={state.current?.id ?? null} memoryKey="library.downloads" batchSize={20}
            removable menu={!!onMenu} onMenu={onMenu} onRemove={(t) => void engine.removeDownload(t.id)} emptyKey="noDownloads" />
        </section>
      )}

      {f === 'pod' && (
        <section className="lib-sec">
          <div className="pl-rows">
            <a className="pl-row pl-row-link" href="#/podcasts">
              <span className="pl-row-art pin-ico tone-amber"><Icon name="mic" size={20} /></span>
              <span className="pl-row-txt"><b>{tr(lang, 'podcasts')}</b><span>{tr(lang, 'podDiscover')}</span></span>
              <Icon name="chev" size={16} />
            </a>
            <a className="pl-row pl-row-link" href="#/podnew">
              <span className="pl-row-art pin-ico tone-violet"><Icon name="spark" size={20} /></span>
              <span className="pl-row-txt"><b>{tr(lang, 'podNew')}</b><span>{tr(lang, 'podcasts')}</span></span>
              <Icon name="chev" size={16} />
            </a>
          </div>
        </section>
      )}

      {menuFor && (
        <PlaylistMenu lang={lang} playlist={menuFor} onClose={() => setMenuFor(null)}
          onOpen={() => { setMenuFor(null); navigate('#/playlist/' + menuFor.id) }}
          onDelete={() => { setConfirmDel({ id: menuFor.id, name: menuFor.name }); setMenuFor(null) }} />
      )}
      {confirmDel && (
        <ConfirmDialog title={tr(lang, 'delete') + ' « ' + confirmDel.name + ' » ?'} confirmLabel={tr(lang, 'delete')} cancelLabel={tr(lang, 'cancel')}
          onConfirm={() => { onDeletePlaylist(confirmDel.id); setConfirmDel(null) }} onCancel={() => setConfirmDel(null)} />
      )}
      {createOpen && <CreatePlaylistSheet lang={lang} onClose={() => setCreateOpen(false)} />}
      {importOpen && <ImportSheetLazy lang={lang} initialUrl={shareUrl} onClose={() => { setImportOpen(false); setShareUrl('') }} onImported={() => { setImportOpen(false); void engine.loadPlaylists() }} />}
    </>
  )
}

function useEscape(onClose: () => void) {
  const ref = useRef(onClose)
  ref.current = onClose
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); ref.current() } }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])
}

function PlaylistMenu({ lang, playlist, onClose, onOpen, onDelete }: { lang: Lang; playlist: PlaylistSummary; onClose(): void; onOpen(): void; onDelete(): void }) {
  useEscape(onClose)
  return (
    <div className="sheet small-sheet" id="plmenu" role="dialog" aria-modal="true" aria-label={playlist.name}>
      <div className="sheet-grab" />
      <button className="sheet-close" aria-label={tr(lang, 'close')} onClick={onClose} autoFocus><Icon name="close" size={16} /></button>
      <h2 className="queue-title">{playlist.name}</h2>
      <div className="queue-list">
        <button className="q-row" type="button" onClick={onOpen}><Icon name="library" size={17} /><div className="track-txt"><div className="track-title">{tr(lang, 'open')}</div></div></button>
        <button className="q-row q-danger" type="button" onClick={onDelete}><Icon name="trash" size={17} /><div className="track-txt"><div className="track-title">{tr(lang, 'delete')}</div></div></button>
      </div>
    </div>
  )
}

function CreatePlaylistSheet({ lang, onClose }: { lang: Lang; onClose(): void }) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  useEscape(onClose)
  const create = async () => {
    const n = name.trim()
    if (!n || busy) return
    setBusy(true)
    try { await engine.createPlaylist(n); onClose() } catch { setBusy(false) }
  }
  return (
    <div className="sheet small-sheet" id="plcreate" role="dialog" aria-modal="true" aria-label={tr(lang, 'createPlaylistTitle')}>
      <div className="sheet-grab" />
      <button className="sheet-close" aria-label={tr(lang, 'close')} onClick={onClose}><Icon name="close" size={16} /></button>
      <h2 className="queue-title">{tr(lang, 'createPlaylistTitle')}</h2>
      <div className="add-new">
        <input value={name} placeholder={tr(lang, 'newPlaylist')} aria-label={tr(lang, 'createPlaylistTitle')} autoFocus onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void create() }} />
        <button className="btn-primary" type="button" onClick={() => void create()} disabled={busy || !name.trim()}>{tr(lang, 'create')}</button>
      </div>
    </div>
  )
}

function ImportSheetLazy(props: { lang: Lang; initialUrl?: string; onClose(): void; onImported(): void }) {
  const [Mod, setMod] = useState<null | React.ComponentType<typeof props>>(null)
  useEffect(() => { void import('../components/ImportSheet').then((m) => setMod(() => m.ImportSheet)) }, [])
  if (!Mod) return null
  return <Mod {...props} />
}

export function authMessage(err: unknown, lang: Lang): string {
  if (err instanceof ApiError) {
    if (err.status === 401) return tr(lang, 'loginError')
    if (err.status === 409) return tr(lang, 'registerTaken')
    if (err.status === 403) return tr(lang, 'inviteCodeInvalid')
    if (err.status === 400) {
      if (/nom invalide/.test(err.message)) return tr(lang, 'registerUsername')
      if (/trop court/.test(err.message)) return tr(lang, 'registerPassword')
    }
  }
  return err instanceof Error ? err.message : tr(lang, 'error')
}
