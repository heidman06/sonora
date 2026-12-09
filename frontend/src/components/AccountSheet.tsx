import { useEffect, useRef, useState } from 'react'
import type { UiState } from '../audio/usePlayer'
import type { Lang } from '../lib/types'
import { tr } from '../lib/i18n'
import { engine } from '../audio/engine'
import { navigate } from '../lib/hooks'
import { useInstallPrompt } from '../lib/install'
import { resetApp } from '../lib/sw'
import { authMessage } from '../views/LibraryView'
import { Icon } from './Icon'

interface Props {
  state: UiState
  lang: Lang
  theme: 'dark' | 'light'
  onTheme: (t: 'dark' | 'light') => void
  onClose: () => void
}

// Compte et réglages (design Liquid Glass premium) : ce qui encombrait la Bibliothèque
// (comptes, langue, fondu, thème, installation, version, déconnexion) vit derrière l'avatar.
export function AccountSheet({ state, lang, theme, onTheme, onClose }: Props) {
  const closeRef = useRef<HTMLButtonElement>(null)
  const [adding, setAdding] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { canInstall, promptInstall } = useInstallPrompt()
  const closeFn = useRef(onClose)
  closeFn.current = onClose

  useEffect(() => { closeRef.current?.focus() }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); closeFn.current() } }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!username.trim() || !password) { setError(tr(lang, 'fillFields')); return }
    setBusy(true); setError('')
    try {
      await engine.login(username.trim(), password)
      setUsername(''); setPassword(''); setAdding(false)
    } catch (err) {
      setError(authMessage(err, lang))
    } finally { setBusy(false) }
  }

  const initial = (state.user || '?').slice(0, 1).toUpperCase()
  const seg = <T extends string | number>(values: readonly T[], current: T, label: (v: T) => string, pick: (v: T) => void) => (
    <div className="seg-lang">
      {values.map((v) => <button key={String(v)} type="button" className={current === v ? 'on' : ''} aria-pressed={current === v} onClick={() => pick(v)}>{label(v)}</button>)}
    </div>
  )

  return (
    <>
      <div className="acc-backdrop" onClick={onClose} />
      <div className="sheet small-sheet" id="account" role="dialog" aria-modal="true" aria-label={tr(lang, 'account')}>
        <div className="sheet-grab" />
        <button ref={closeRef} className="sheet-close" aria-label={tr(lang, 'close')} onClick={onClose}><Icon name="close" size={16} /></button>
        <div className="acc-head">
          <span className="acc-avatar" aria-hidden="true">{state.token ? initial : <Icon name="user" size={24} />}</span>
          <span className="acc-who">
            <b>{state.token ? state.user : tr(lang, 'guest')}</b>
            <span>{state.token
              ? state.playlists.length + ' ' + tr(lang, 'accountPlaylists') + ' · ' + state.likes.length + ' ' + tr(lang, 'likedCount')
              : tr(lang, 'noSession')}</span>
          </span>
        </div>

        {!state.token && (
          <button className="btn-wide" type="button" onClick={() => { onClose(); navigate('#/library') }}>{tr(lang, 'signIn')}</button>
        )}

        {state.token && (
          <>
            <div className="acc-label">{tr(lang, 'accounts')}</div>
            <div className="accounts" style={{ marginTop: 0 }}>
              {state.accounts.map((account) => (
                <button className={'acc-chip' + (account.user === state.user ? ' on' : '')} key={account.user} onClick={() => void engine.setActiveUser(account.user)}>
                  <Icon name="user" size={14} />{account.user}
                </button>
              ))}
              <button className="acc-add" onClick={() => setAdding((v) => !v)} aria-expanded={adding}><Icon name="plus" size={15} /> {tr(lang, 'addAccount')}</button>
            </div>
            {adding && (
              <form className="login-card" style={{ marginTop: 12, padding: 16 }} onSubmit={submit}>
                <p style={{ marginBottom: 12 }}>{tr(lang, 'oneAccount')}</p>
                <div className="field"><input value={username} placeholder={tr(lang, 'username')} autoCapitalize="none" autoComplete="username" onChange={(e) => setUsername(e.target.value)} /></div>
                <div className="field"><input value={password} type="password" placeholder={tr(lang, 'password')} autoComplete="current-password" onChange={(e) => setPassword(e.target.value)} /></div>
                <button className="btn-wide" type="submit" disabled={busy}>{busy ? tr(lang, 'loggingIn') : tr(lang, 'signIn')}</button>
                {error && <div className="form-err">{error}</div>}
              </form>
            )}
          </>
        )}

        <div className="acc-label">{tr(lang, 'settings')}</div>
        <div className="acc-group">
          <div className="acc-row"><span>{tr(lang, 'language')}</span>{seg(['fr', 'en', 'es'] as const, state.lang as Lang, (v) => v.toUpperCase(), (v) => engine.setLang(v))}</div>
          <div className="acc-row"><span>{tr(lang, 'crossfade')}</span>{seg([0, 3, 6, 10] as const, state.crossfade as 0 | 3 | 6 | 10, (s) => (s === 0 ? tr(lang, 'crossfadeOff') : s + ' s'), (s) => engine.setCrossfade(s))}</div>
          <div className="acc-row"><span>{tr(lang, 'smartAudio')}</span>{seg(['on', 'off'] as const, state.smart ? 'on' : 'off', (v) => tr(lang, v === 'on' ? 'smartOn' : 'smartOff'), (v) => engine.setSmart(v === 'on'))}</div>
          <div className="acc-row"><span>{tr(lang, 'theme')}</span>{seg(['dark', 'light'] as const, theme, (v) => tr(lang, v === 'dark' ? 'themeDark' : 'themeLight'), onTheme)}</div>
          {canInstall && <button className="acc-row" type="button" onClick={() => void promptInstall()}><span>{tr(lang, 'installApp')}</span><Icon name="download" size={17} /></button>}
          <div className="acc-row"><span>{tr(lang, 'version')}</span><span className="acc-meta">{__APP_VERSION__}</span></div>
          <button className="acc-row" type="button" onClick={() => void resetApp()}><span>{tr(lang, 'resetApp')}</span><Icon name="chev" size={16} /></button>
        </div>
        {state.hls && <p className="acc-note">{tr(lang, 'crossfadeIos')}</p>}
        <p className="acc-note">{tr(lang, 'smartNote')}</p>

        {state.token && (
          <div className="acc-group" style={{ marginTop: 14 }}>
            <button className="acc-row danger" type="button" onClick={() => { onClose(); void engine.logout() }}>{tr(lang, 'logout')}</button>
          </div>
        )}
      </div>
    </>
  )
}
