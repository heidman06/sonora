import type { UiState } from '../audio/usePlayer'
import type { Route } from '../lib/hooks'
import type { Lang } from '../lib/types'
import { tr } from '../lib/i18n'
import { Icon } from './Icon'
import { Art } from './Art'
import { BrandMark } from './BrandMark'

interface Props { lang: Lang; state: UiState; route: Route; onAccount: () => void }

export function DesktopSidebar({ lang, state, route, onAccount }: Props) {
  const nav = [
    { tab: 'listen', href: '#/listen', ico: 'listen', label: tr(lang, 'listen') },
    { tab: 'search', href: '#/search', ico: 'search', label: tr(lang, 'search') },
    { tab: 'library', href: '#/library', ico: 'library', label: tr(lang, 'library') },
  ] as const
  return (
    <aside className="desktop-sidebar">
      <a className="side-brand" href="#/listen">
        <BrandMark />
        <span className="side-brand-name">Sonora</span>
      </a>
      <nav className="side-nav">
        {nav.map((item) => (
          <a key={item.tab} className={'side-link' + (route.tab === item.tab ? ' on' : '')} href={item.href}>
            <Icon name={item.ico} size={20} /><span>{item.label}</span>
          </a>
        ))}
      </nav>
      <div className="side-sep" />
      <div className="side-label">{tr(lang, 'podcasts')}</div>
      <a className={'side-link' + (route.name === 'podcasts' || route.name === 'podshow' ? ' on' : '')} href="#/podcasts"><Icon name="note" size={20} /><span>{tr(lang, 'podDiscover')}</span></a>
      <a className={'side-link' + (route.name === 'podnew' ? ' on' : '')} href="#/podnew"><Icon name="spark" size={20} /><span>{tr(lang, 'podNew')}</span></a>
      <div className="side-sep" />
      <div className="side-label">{tr(lang, 'yourPlaylists')}</div>
      <div className="side-playlists">
        {state.playlists.slice(0, 8).map((playlist) => (
          <a className="side-playlist" key={playlist.id} href={'#/playlist/' + playlist.id}>
            <Art id={playlist.cover?.[0]} size="mq" />
            <span>{playlist.name}</span>
          </a>
        ))}
        {!state.playlists.length && <div className="side-empty">{tr(lang, 'noPlaylistsHint')}</div>}
      </div>
      <a className="side-all" href="#/library">{tr(lang, 'seeAll')}</a>
      <button className="side-account" type="button" aria-haspopup="dialog" onClick={onAccount}>
        <span className="acc-avatar" aria-hidden="true">{state.token && state.user ? state.user.slice(0, 1).toUpperCase() : <Icon name="user" size={16} />}</span>
        <span className="side-account-txt"><b>{state.token ? state.user : tr(lang, 'guest')}</b><span>{tr(lang, 'account')}</span></span>
      </button>
    </aside>
  )
}
