import { Api, thumbOf } from '../lib/api'
import { downloadAll, downloadDel, downloadGet, downloadPut, lireManifest, manifestSync } from '../lib/idb'
import { storage, userKey } from '../lib/storage'
import { tr } from '../lib/i18n'
import { installSleep, type SleepMode } from './sleep'
import { installCrossfade, type CrossfadeHandle } from './crossfade'
import { attachEpisodeProgress } from './episodeProgress'
import { hlsPlan } from './hlsPlan'
import { fetchSegmentState, watchHlsSegment } from './hlsSkip'
import { frozenWhileAway, mayAutoResume } from './resumePolicy'
import { documentTitleFor, mediaArtwork, wantsSeekButtons } from './mediaMeta'
import { isArtMissing } from '../lib/img'
import { ListenTracker, type ListenKind } from './listenTracker'
import { newRadio, noteFinal, noteLike, nextSeed, freshTracks, steeredQueue, REFILL_BELOW, type RadioSession } from './radioSteer'
import type { Account, AudioInfo, AuthResponse, DownloadRecord, Lang, PlaylistSummary, Track } from '../lib/types'

export const IS_IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

type Repeat = 'off' | 'all' | 'one'
type ToastFn = (message: string) => void

export interface PlayerState {
  ready: boolean
  user: string
  token: string
  accounts: Account[]
  lang: Lang
  playlists: PlaylistSummary[]
  likes: Track[]
  downloads: DownloadRecord[]
  queue: Track[]
  current: Track | null
  playing: boolean
  currentTime: number
  duration: number
  volume: number
  repeat: Repeat
  shuffle: boolean
  hls: boolean
  loadingTrack: string
  downloading: Record<string, boolean>
  downloadProgress: Record<string, number>
  stale: { playlists: boolean; likes: boolean }
  sleep: { mode: string; endsAt: number }
  crossfade: number
  /** Volume égal entre les titres + blancs de début/fin coupés (analyse serveur). */
  smart: boolean
  rate: number
  swUpdate: boolean
  authError: string
  toast: string
}

interface HlsState {
  active: boolean
  queue: Track[]
  durs: number[]
  offsets: number[]
  cooldownUntil: number
}

function initialState(): PlayerState {
  return {
    ready: false,
    user: storage.get('user', ''),
    token: storage.get('token', ''),
    accounts: storage.get('accounts', [] as Account[]),
    lang: storage.get('lang', 'en') as Lang,
    playlists: [],
    likes: [],
    downloads: [],
    queue: [],
    current: null,
    playing: false,
    currentTime: 0,
    duration: 0,
    volume: storage.get('volume', 0.9),
    repeat: storage.get('repeat', 'off') as Repeat,
    shuffle: false,
    hls: false,
    loadingTrack: '',
    downloading: {},
    downloadProgress: {},
    stale: { playlists: false, likes: false },
    sleep: { mode: 'off', endsAt: 0 },
    crossfade: storage.get('crossfade', 0),
    smart: storage.get('smart', true),
    rate: storage.get('rate', 1),
    swUpdate: false,
    authError: '',
    toast: '',
  }
}

// Préchargement mémoire : délai après le début de lecture / la modif de file,
// et taille maximale tirée en RAM (au-delà, lecture réseau normale).
const PRELOAD_DELAY_MS = 4000
const PRELOAD_MAX_BYTES = 40 * 1024 * 1024
const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAESsAABErAAABAAgAZGF0YQAAAAA='

function preloadable(t: Track | undefined): t is Track {
  return !!t && !!t.id && t.kind !== 'episode'
}

function saveDataOn(): boolean {
  try { return !!(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData } catch { return false }
}

/** Onglet du navigateur (et repli iOS sans métadonnées) : « Titre · Artiste » pendant l'écoute. */
function syncDocumentTitle(t: Track | null): void {
  try {
    const next = documentTitleFor(t)
    if (document.title !== next) document.title = next
  } catch { /* noop */ }
}

function fmt(sec: number): string {
  if (!sec || sec < 0) return '0:00'
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return m + ':' + (s < 10 ? '0' : '') + s
}

export class PlayerEngine {
  readonly api = new Api()
  private state: PlayerState = initialState()
  private listeners = new Set<() => void>()
  private media: HTMLAudioElement
  private blobUrl = ''
  private hls: HlsState = { active: false, queue: [], durs: [], offsets: [], cooldownUntil: 0 }
  private intentPlay = false
  /** Reprise automatique (voir resumePolicy) : dernière demande de lecture, dernière progression réelle. */
  private lastPlayRequestAt = 0
  private lastProgressAt = 0
  private progressPos = -1
  private resumeBlocked = false
  private hiddenAt = 0
  private hiddenPos = 0
  /** Titre mis en pause après un incident : la prochaine lecture repart de cette position. */
  private parked: { id: string; at: number } | null = null
  private stallTimer: number | null = null
  private toastTimer: number | null = null
  private watchdogTries = 0
  private skipCount = 0
  private historyLoadedFor = ''
  private preShuffle: Track[] | null = null
  private fadeMedia: HTMLAudioElement | null = null
  private fadeBlobUrl = ''
  private fadeBlobId = ''
  private xfade: CrossfadeHandle | null = null
  private sleepHalted = false
  private onToast: ToastFn | null = null
  /** Écoute réelle : secondes vraiment écoutées, envoyées au serveur (goûts, mix, stats). */
  private tracker = new ListenTracker({
    send: (t, seconds, duration) => this.api.listen(t, seconds, duration),
    final: (t, kind, natural) => this.onListenFinal(t, kind, natural),
  })
  /** Prochain changement de titre = fin naturelle (pas un zap). */
  private advanceNatural = false
  /** Titres de la file iOS joués en entier pendant que l'app dormait. */
  private crossedTracks: Track[] = []
  /** Analyses audio connues (volume égal, blancs). */
  private audioInfo = new Map<string, AudioInfo>()
  private audioAskedAt = new Map<string, number>()
  private outroDoneFor = ''
  /** Radio adaptative en cours (null hors radio). */
  private radio: RadioSession | null = null

  constructor() {
    this.media = document.createElement('audio')
    this.media.id = 'sonora-media'
    this.media.preload = 'auto'
    this.media.setAttribute('playsinline', '')
    document.body.appendChild(this.media)
    const active = storage.get('active', '')
    const accounts = storage.get('accounts', [] as Account[])
    const acc = accounts.find((a) => a.user === active) || accounts.find((a) => a.user === this.state.user)
    if (acc) { this.state.user = acc.user; this.state.token = acc.token || '' }
    this.api.setToken(this.state.token)
    this.bindMedia()
    this.media.playbackRate = this.state.rate
    this.media.defaultPlaybackRate = this.state.rate
    installSleep({
      media: this.media,
      read: () => ({ currentTime: this.state.currentTime, duration: this.state.duration }),
      get: () => this.state.sleep as { mode: SleepMode; endsAt: number },
      expire: () => { this.sleepHalted = true; this.media.pause(); this.patch({ playing: false, sleep: { mode: 'off', endsAt: 0 } }); this.toast(tr(this.state.lang, 'sleepDone')) },
      endStop: () => { this.sleepHalted = true; this.media.pause(); this.patch({ playing: false, sleep: { mode: 'off', endsAt: 0 } }); this.toast(tr(this.state.lang, 'sleepDone')) },
    })
    this.xfade = installCrossfade({
      media: this.media,
      read: () => ({ hls: this.state.hls, repeat: this.state.repeat, currentTime: this.state.currentTime, duration: this.effectiveEnd(), volume: this.effVolume(this.state.current?.id), sleepMode: this.state.sleep.mode, sleepEndsAt: this.state.sleep.endsAt, sleepHalted: this.sleepHalted }),
      nextVolume: () => this.effVolume(this.state.queue[this.currentIndex() + 1]?.id),
      fade: () => (this.state.current?.kind === 'episode' ? 0 : this.state.crossfade),
      next: () => { const n = this.state.queue[this.currentIndex() + 1]; return n && n.kind !== 'episode' ? { id: n.id, duration: n.duration || 0 } : null },
      startSecondary: async (src) => {
        if (!this.fadeMedia) {
          this.fadeMedia = document.createElement('audio')
          this.fadeMedia.id = 'sonora-fade'
          this.fadeMedia.preload = 'auto'
          this.fadeMedia.defaultPlaybackRate = this.state.rate
          this.fadeMedia.playbackRate = this.state.rate
          this.fadeMedia.setAttribute('playsinline', '')
          document.body.appendChild(this.fadeMedia)
        }
        const nxt = this.state.queue[this.currentIndex() + 1]
        const id = nxt?.id || ''
        // Le titre préchargé en mémoire sert aussi au fondu (pas de réseau au moment critique).
        const pre = id ? this.takePreload(id) : ''
        const rec = id && !pre ? await downloadGet(id).catch(() => null) : null
        if (pre) { this.revokeFadeBlob(); this.fadeBlobUrl = pre; this.fadeBlobId = id; this.fadeMedia.src = pre }
        else if (rec?.blob && rec.blob.size > 0) { this.revokeFadeBlob(); this.fadeBlobUrl = URL.createObjectURL(rec.blob); this.fadeBlobId = id; this.fadeMedia.src = this.fadeBlobUrl }
        else this.fadeMedia.src = src
        this.fadeMedia.load()
        return this.fadeMedia
      },
      relay: async (position) => {
        const idx = this.currentIndex() + 1
        const track = this.state.queue[idx]
        const fade = this.fadeMedia
        const stopFade = (): void => { if (fade) { fade.pause(); fade.removeAttribute('src'); fade.load() } }
        if (!track) {
          // Primaire encore là : simple abandon. Déjà terminé : on enchaîne normalement.
          if (!this.media.ended) throw new Error('no next')
          stopFade(); this.media.volume = this.effVolume(this.state.current?.id)
          window.setTimeout(() => this.playNext(true), 0)
          return
        }
        const src = fade ? fade.src : ''
        this.revokeBlob()
        if (this.fadeBlobUrl) { this.blobUrl = this.fadeBlobUrl; this.fadeBlobUrl = ''; this.fadeBlobId = ''; this.media.src = this.blobUrl }
        else this.media.src = src
        this.media.load()
        try { this.media.currentTime = position } catch { /* noop */ }
        // Le secondaire reste audible pendant que le principal démarre en silence, puis se
        // recale sur lui : bascule sans trou (avant : pause du secondaire d'abord → blanc).
        this.media.volume = 0
        try { await this.media.play() } catch {
          // Le primaire est déjà remplacé : plus d'« abandon » possible. Repli sur
          // l'enchaînement normal du titre suivant, pour ne jamais rester muet et désynchronisé.
          stopFade(); this.media.volume = this.effVolume(this.state.current?.id)
          window.setTimeout(() => {
            const qi = this.state.queue.findIndex((t) => t.id === track.id)
            if (qi >= 0) void this.playTrack(track, this.state.queue, qi)
            else this.playNext(true)
          }, 0)
          return
        }
        if (fade && !fade.paused) {
          try { this.media.currentTime = fade.currentTime } catch { /* noop */ }
          await new Promise<void>((r) => {
            const t = window.setTimeout(r, 250)
            this.media.addEventListener('seeked', () => { window.clearTimeout(t); r() }, { once: true })
          })
        }
        this.media.volume = this.effVolume(track.id)
        stopFade()
        if (this.sleepHalted) {
          this.media.pause()
          this.patch({ playing: false, sleep: { mode: 'off', endsAt: 0 } })
          this.toast(tr(this.state.lang, 'sleepDone'))
          return // pas d'historique fantôme ni de reprise sur le suivant
        }
        this.advanceNatural = true // fondu enchaîné : le titre précédent est allé au bout
        this.patch({ current: track, currentTime: this.media.currentTime || position, duration: track.duration || this.state.duration })
        this.persistQueue()
        this.api.pushHistory(track)
        this.updateMediaSession()
        this.prefetchNext()
      },
      abandon: () => {
        if (this.fadeMedia) { this.fadeMedia.pause(); this.fadeMedia.removeAttribute('src'); this.fadeMedia.load() }
        // Le blob du titre suivant n'est pas jeté : il resservira à l'enchaînement normal.
        if (this.fadeBlobUrl && this.fadeBlobId && !this.preload) { this.preload = { id: this.fadeBlobId, url: this.fadeBlobUrl }; this.fadeBlobUrl = '' }
        this.fadeBlobId = ''
        this.revokeFadeBlob()
        this.media.volume = this.effVolume(this.state.current?.id)
      },
      rampTick: (a, b) => { this.media.volume = a; if (this.fadeMedia) this.fadeMedia.volume = b },
    })
    document.addEventListener('pointerdown', this.unlock, { capture: true, once: true })
    document.addEventListener('touchstart', this.unlock, { capture: true, once: true })
    this.api.onUnauthorized = () => this.handleUnauthorized()
  }

  // ---------- store ----------
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): PlayerState => this.state

  private patch(patch: Partial<PlayerState>): void {
    // Écrit seulement si la valeur change : patch() tourne 4×/s pendant la lecture et
    // une écriture sur <html> peut invalider le style de tout le document.
    try { const v = (patch.playing ?? this.state.playing) ? '1' : '0'; const d = document.documentElement.dataset; if (d.playing !== v) d.playing = v } catch (e) { /* noop */ }
    const prevCurrent = this.state.current
    this.state = { ...this.state, ...patch }
    // Tout changement de titre (y compris suivant/précédent dans la file HLS iOS) met à jour
    // l'écran verrouillé ; updateMediaSession() ignore les appels sans changement réel.
    if ('current' in patch && patch.current !== prevCurrent) this.updateMediaSession()
    // File iOS : chaque nouveau titre (auto, suivant, précédent) est vérifié côté serveur.
    if ('current' in patch && this.hls.active && patch.current && patch.current.id !== prevCurrent?.id) this.checkHlsSegment(patch.current)
    if ('current' in patch && (patch.current?.id || '') !== (prevCurrent?.id || '')) {
      const natural = this.advanceNatural
      const crossed = this.crossedTracks
      this.advanceNatural = false
      this.crossedTracks = []
      this.tracker.change(patch.current || null, { natural, crossed })
      this.onTrackChanged()
    }
    for (const listener of this.listeners) listener()
  }

  // ---------- volume égal, blancs coupés, radio adaptative ----------
  private gainFor(id?: string): number {
    if (!this.state.smart || !id) return 1
    const a = this.audioInfo.get(id)
    return a && a.gain < 0 ? Math.pow(10, a.gain / 20) : 1
  }

  private effVolume(id?: string, volume = this.state.volume): number {
    return Math.max(0, Math.min(1, volume * this.gainFor(id)))
  }

  /** Fin utile du titre courant : avant le blanc final quand il est connu (mode direct). */
  private effectiveEnd(): number {
    const d = this.state.duration
    const a = this.state.smart && !this.state.hls ? this.audioInfo.get(this.state.current?.id || '') : undefined
    if (a && a.outro > 0 && d > 0 && d - a.outro >= 0.8 && a.outro > d * 0.5) return a.outro
    return d
  }

  private introFor(id: string): number {
    if (!this.state.smart) return 0
    const a = this.audioInfo.get(id)
    return a && a.intro >= 0.4 && a.intro < 20 ? a.intro : 0
  }

  private onTrackChanged(): void {
    const cur = this.state.current
    this.outroDoneFor = ''
    if (!cur || cur.kind === 'episode') return
    if (!this.hls.active && !this.xfade?.isActive()) this.media.volume = this.effVolume(cur.id)
    this.refreshAudioInfo()
    if (this.radio) void this.refillRadio()
  }

  /** Analyse du titre courant et des 3 suivants (mode direct ; la file iOS est traitée côté serveur). */
  private refreshAudioInfo(): void {
    if (!this.state.token || this.hls.active) return
    const list = this.state.queue
    const idx = this.currentIndex()
    const now = Date.now()
    const ids = list.slice(idx, idx + 4).filter((t) => t && t.id && t.kind !== 'episode' && !this.audioInfo.has(t.id) && now - (this.audioAskedAt.get(t.id) || 0) > 60000).map((t) => t.id)
    if (!ids.length) return
    for (const id of ids) this.audioAskedAt.set(id, now)
    if (this.audioAskedAt.size > 400) this.audioAskedAt.clear()
    void this.api.audio(ids).then((items) => {
      for (const [id, a] of Object.entries(items)) this.audioInfo.set(id, a)
      if (this.audioInfo.size > 600) this.audioInfo.delete(this.audioInfo.keys().next().value as string)
      this.applyLateAudioInfo()
    }).catch(() => {})
  }

  /** Analyse arrivée après le départ du titre : appliquée seulement s'il vient de commencer. */
  private applyLateAudioInfo(): void {
    const cur = this.state.current
    if (!cur || !this.audioInfo.has(cur.id) || this.hls.active || this.xfade?.isActive()) return
    const t = this.media.currentTime || 0
    if (t > 4) return
    const intro = this.introFor(cur.id)
    if (intro && t < intro - 0.2 && t < 2) { try { this.media.currentTime = intro } catch { /* noop */ } }
    const target = this.effVolume(cur.id)
    const from = this.media.volume
    if (Math.abs(from - target) < 0.01) return
    const start = Date.now()
    const tick = (): void => {
      if (this.state.current?.id !== cur.id || this.xfade?.isActive()) return
      const k = Math.min(1, (Date.now() - start) / 400)
      this.media.volume = from + (target - from) * k
      if (k < 1) window.setTimeout(tick, 40)
    }
    tick()
  }

  /** Blanc final (mode direct, sans fondu) : on enchaîne dès la fin de la musique. */
  private checkOutro(): void {
    const cur = this.state.current
    if (!cur || cur.kind === 'episode' || this.hls.active || !this.state.smart) return
    if (this.state.repeat === 'one' || this.state.sleep.mode === 'end' || this.sleepHalted) return
    if (this.xfade?.isActive() || this.outroDoneFor === cur.id || this.media.paused) return
    const end = this.effectiveEnd()
    if (end >= this.state.duration || this.media.currentTime < end) return
    this.outroDoneFor = cur.id
    const queue = this.state.queue
    const idx = this.currentIndex()
    if (idx + 1 >= queue.length && this.state.repeat !== 'all') return // dernier titre : il finit normalement
    this.advanceNatural = true
    this.playNext(true)
  }

  setSmart(on: boolean): void {
    storage.set('smart', on)
    this.patch({ smart: on })
    if (!this.hls.active && !this.xfade?.isActive()) this.media.volume = this.effVolume(this.state.current?.id)
  }

  /** Radio lancée depuis une ambiance, une recherche ou un titre : file adaptative. */
  playRadio(seed: string, tracks: Track[]): void {
    if (!tracks.length) return
    this.radio = newRadio(seed)
    void this.playTrack(tracks[0], tracks, 0, { keepRadio: true })
  }

  private onListenFinal(t: { id: string; artist: string }, kind: ListenKind, natural: boolean): void {
    const r = this.radio
    if (!r) return
    if (noteFinal(r, t, kind, natural)) void this.steerRadio()
  }

  private applyRadioQueue(queue: Track[]): boolean {
    // File iOS : la reconstruire coupe un instant le son ; jamais en arrière-plan (lecture non garantie).
    if (this.hls.active && (document.visibilityState !== 'visible' || !this.state.playing)) return false
    this.patch({ queue })
    this.persistQueue()
    if (this.hls.active) this.rebuildHls(Math.max(0, queue.findIndex((t) => t.id === this.state.current?.id)))
    return true
  }

  private async steerRadio(): Promise<void> {
    const r = this.radio
    if (!r || r.busy) return
    r.busy = true
    try {
      const fresh = r.streak >= 2 ? await this.api.radio(nextSeed(r), 30).catch(() => [] as Track[]) : []
      if (this.radio !== r) return
      const queue = this.state.queue
      const idx = queue.findIndex((t) => t.id === this.state.current?.id)
      if (idx < 0) return
      const next = steeredQueue(queue, idx, fresh, r)
      if (next.map((t) => t.id).join() === queue.map((t) => t.id).join()) return
      if (this.applyRadioQueue(next) && fresh.length) r.streak = 0
    } finally { r.busy = false }
  }

  private async refillRadio(): Promise<void> {
    const r = this.radio
    if (!r || r.busy) return
    const queue = this.state.queue
    const idx = queue.findIndex((t) => t.id === this.state.current?.id)
    if (idx < 0 || queue.length - idx - 1 >= REFILL_BELOW) return
    r.busy = true
    try {
      const fresh = await this.api.radio(nextSeed(r), 30).catch(() => [] as Track[])
      if (this.radio !== r) return
      const add = freshTracks(fresh, this.state.queue, r)
      if (add.length) this.applyRadioQueue(this.state.queue.concat(add).slice(-120))
    } finally { r.busy = false }
  }

  // Titre indisponible en file iOS : le serveur sert du silence de la durée annoncée ; on le
  // détecte via /musique/hls/etat/<id> et on passe au suivant au lieu d'avancer sur un titre muet.
  private hlsCheckSeq = 0
  private checkHlsSegment(track: Track): void {
    if (!track.id || track.kind === 'episode') return
    const seq = ++this.hlsCheckSeq
    void watchHlsSegment(track.id, {
      fetchState: fetchSegmentState,
      still: () => seq === this.hlsCheckSeq && this.hls.active && this.state.current?.id === track.id,
      onSilence: () => { this.toast(tr(this.state.lang, 'toastUnavailableNext')); this.playNext(true) },
    })
  }

  private toast(message: string): void {
    this.onToast?.(message)
    this.patch({ toast: message })
    if (this.toastTimer) window.clearTimeout(this.toastTimer)
    this.toastTimer = window.setTimeout(() => this.patch({ toast: '' }), 2300)
  }

  setToastHandler(fn: ToastFn | null): void { this.onToast = fn }

  showToast(message: string): void { this.toast(message) }

  // ---------- auth / accounts ----------
  private booted = false
  private bootGestureArmed = false
  /** Dernières métadonnées Media Session posées (évite de recréer la pochette 4×/s). */
  private msKey = ''
  /** Titre pour lequel les métadonnées ont déjà été reposées au premier 'playing'. */
  private msPlayingKey = ''
  async boot(): Promise<void> {
    if (this.booted) return
    this.booted = true
    const active = storage.get('active', '')
    const accounts = storage.get('accounts', [] as Account[])
    const acc = accounts.find((a) => a.user === active) || accounts.find((a) => a.user === this.state.user)
    if (acc) {
      this.api.setToken(acc.token || '')
      this.patch({ user: acc.user, token: acc.token || '', accounts })
    } else {
      this.api.setToken(this.state.token)
    }
    // Reouverture a froid : jamais de lecture automatique (iOS peut restaurer la
    // session media). On garde la file/le titre pour reprise manuelle, sans src.
    // Fait AVANT d'afficher l'app : un « play » tapé pendant le rafraîchissement
    // de la bibliothèque ne doit plus être coupé par cette remise à zéro.
    this.media.pause()
    this.media.removeAttribute('src')
    await this.loadLocalUser()
    this.patch({ ready: true, playing: false, loadingTrack: '' })
    // L'interface s'affiche tout de suite avec le cache local ; le réseau complète ensuite.
    if (this.state.token) {
      this.api.me().catch(() => { /* offline token is fine */ })
      void this.refreshLibrary().catch(() => { /* cache local conservé */ })
    }
  }

  private async loadLocalUser(): Promise<void> {
    const user = this.state.user || 'guest'
    const queue = storage.get(userKey(this.state.user, 'queue'), [] as Track[])
    const qi = storage.get(userKey(this.state.user, 'qi'), -1)
    const likes = storage.get(userKey(this.state.user, 'favs'), [] as Track[])
    const playlists = storage.get(userKey(this.state.user, 'playlists'), [] as PlaylistSummary[])
    let downloads = await downloadAll().catch(() => [] as DownloadRecord[])
    if (!downloads.length) {
      const man = lireManifest()
      if (man.length) downloads = man.map((m) => ({ ...m, blob: new Blob([]), missing: true }))
    } else {
      manifestSync(downloads)
    }
    const current = queue[qi] || null
    this.patch({ queue, current, likes, downloads, playlists })
    if (current && !this.state.ready) this.patch({ ready: true })
    this.historyLoadedFor = ''
    this.applyThemeLanguage()
    void user
  }

  private applyThemeLanguage(): void {
    document.documentElement.lang = this.state.lang
  }

  async login(username: string, password: string): Promise<Account> {
    const result = await this.api.login(username, password)
    return this.applyAuth(result)
  }

  async register(username: string, password: string, code?: string): Promise<Account> {
    const result = await this.api.register(username, password, code)
    return this.applyAuth(result)
  }

  private async applyAuth(result: AuthResponse): Promise<Account> {
    const name = result.user.username
    const accounts = [{ user: name, token: result.token }, ...this.state.accounts.filter((a) => a.user !== name)]
    this.api.setToken(result.token)
    storage.set('accounts', accounts)
    storage.set('active', name)
    storage.set('user', name)
    storage.set('token', result.token)
    this.patch({ accounts, user: name, token: result.token, authError: '' })
    await this.loadLocalUser()
    await this.refreshLibrary()
    return { user: name, token: result.token }
  }

  async setActiveUser(name: string): Promise<void> {
    const acc = this.state.accounts.find((a) => a.user === name)
    if (!acc) return
    this.cancelFade()
    // Stop the previous account's audio before swapping state (no UI/audio desync).
    this.media.pause()
    this.revokeBlob()
    this.resetPreload()
    this.media.removeAttribute('src')
    this.media.load()
    this.hls.active = false
    this.sleepHalted = false
    this.patch({ playing: false, current: null, queue: [], currentTime: 0, duration: 0, hls: false })
    this.api.setToken(acc.token)
    storage.set('active', name)
    storage.set('user', name)
    storage.set('token', acc.token)
    this.patch({ user: name, token: acc.token })
    await this.loadLocalUser()
    await this.refreshLibrary()
  }

  async logout(): Promise<void> {
    await this.api.logout()
    const accounts = this.state.accounts.filter((a) => a.user !== this.state.user)
    storage.set('accounts', accounts)
    storage.del('active')
    storage.del('user')
    storage.del('token')
    this.api.setToken('')
    this.cancelFade()
    this.media.pause()
    this.resetPreload()
    this.patch({ user: '', token: '', accounts, playlists: [], likes: [], queue: [], current: null, playing: false })
  }

  private handleUnauthorized(): void {
    storage.del('active')
    storage.del('token')
    this.patch({ user: '', token: '', authError: tr(this.state.lang, 'sessionExpired') })
  }

  // ---------- data ----------
  async refreshLibrary(): Promise<void> {
    if (!this.state.token) return
    const [playlists, likes, history] = await Promise.all([
      this.api.playlists().catch(() => null),
      this.api.likes().catch(() => null),
      this.api.history(30).catch(() => [] as Track[]),
    ])
    // A failed fetch must never wipe the offline cache (design R9).
    const patch: Partial<PlayerState> = {}
    const stale = { ...this.state.stale }
    if (playlists) { patch.playlists = playlists; storage.set(userKey(this.state.user, 'playlists'), playlists); stale.playlists = false } else stale.playlists = true
    if (likes) { patch.likes = likes; storage.set(userKey(this.state.user, 'favs'), likes); stale.likes = false } else stale.likes = true
    patch.stale = stale
    this.patch(patch)
    if (history.length) storage.set(userKey(this.state.user, 'recent'), history)
  }

  async loadPlaylists(): Promise<PlaylistSummary[]> {
    const playlists = await this.api.playlists().catch(() => null)
    if (playlists) { this.patch({ playlists, stale: { ...this.state.stale, playlists: false } }); storage.set(userKey(this.state.user, 'playlists'), playlists); return playlists }
    this.patch({ stale: { ...this.state.stale, playlists: true } })
    return this.state.playlists
  }

  async createPlaylist(name: string): Promise<PlaylistSummary> {
    const p = await this.api.createPlaylist(name)
    await this.loadPlaylists()
    return p
  }

  async deletePlaylist(id: number | string): Promise<void> {
    await this.api.deletePlaylist(id)
    await this.loadPlaylists()
  }

  async addToPlaylist(playlistId: number | string, track: Track): Promise<void> {
    await this.api.addToPlaylist(playlistId, track)
    await this.loadPlaylists()
    this.toast(tr(this.state.lang, 'toastAdded'))
  }

  isLiked(id: string): boolean {
    return this.state.likes.some((t) => t.id === id)
  }

  async toggleLike(track: Track): Promise<void> {
    const liked = this.isLiked(track.id)
    if (!liked && this.radio) noteLike(this.radio, track.id)
    const likes = liked ? this.state.likes.filter((t) => t.id !== track.id) : [track, ...this.state.likes]
    this.patch({ likes })
    storage.set(userKey(this.state.user, 'favs'), likes)
    try {
      if (liked) await this.api.unlike(track.id)
      else await this.api.like(track)
    } catch {
      this.toast(tr(this.state.lang, 'toastFavNotSaved'))
    }
  }

  // ---------- queue ----------
  private persistQueue(): void {
    storage.set(userKey(this.state.user, 'queue'), this.state.queue)
    storage.set(userKey(this.state.user, 'qi'), Math.max(0, this.state.queue.findIndex((t) => t.id === this.state.current?.id)))
    this.schedulePreload()
  }

  // ---------- préchargement mémoire du titre suivant (mode direct) ----------
  // Le titre n+1 est tiré en blob pendant la lecture du titre n : la transition
  // (fin naturelle, « suivant », fondu) ne touche plus le réseau. Un seul blob
  // en attente ; délai de 4 s pour ne rien tirer pendant un zapping rapide.
  private preload: { id: string; url: string } | null = null
  private preloadCtl: AbortController | null = null
  private preloadingId = ''
  private preloadTimer: number | null = null

  /** Titre qui suivra naturellement le titre courant (file directe, répétition « tout » comprise). */
  private upcoming(): Track | undefined {
    const queue = this.state.queue
    if (!this.state.current || queue.length < 2) return undefined
    const idx = queue.findIndex((t) => t.id === this.state.current?.id)
    if (idx < 0) return undefined
    if (idx + 1 < queue.length) return queue[idx + 1]
    return this.state.repeat === 'all' ? queue[0] : undefined
  }

  private schedulePreload(): void {
    if (this.preloadTimer) { window.clearTimeout(this.preloadTimer); this.preloadTimer = null }
    const next = this.upcoming()
    const keep = (id: string) => id === next?.id || id === this.state.current?.id
    // Un blob ou un téléchargement devenu inutile (file modifiée, saut) est libéré tout de suite.
    if (this.preload && !keep(this.preload.id)) this.dropPreload()
    // Téléchargement en cours d'un titre qui n'est plus « le suivant » (y compris s'il vient de
    // devenir le courant : le lecteur le tire déjà lui-même) : on coupe pour ne pas doubler le débit.
    if (this.preloadCtl && this.preloadingId !== next?.id) { this.preloadCtl.abort(); this.preloadCtl = null; this.preloadingId = '' }
    if (!preloadable(next) || this.hls.active) return
    if (this.preload?.id === next.id || this.preloadingId === next.id) return
    const id = next.id
    this.preloadTimer = window.setTimeout(() => { this.preloadTimer = null; void this.runPreload(id) }, PRELOAD_DELAY_MS)
  }

  private async runPreload(id: string): Promise<void> {
    const next = this.upcoming()
    if (!preloadable(next) || next.id !== id || this.hls.active) return
    if (this.preload?.id === id || this.preloadingId === id) return
    if (saveDataOn()) return
    this.preloadCtl?.abort()
    const ctl = new AbortController()
    this.preloadCtl = ctl
    this.preloadingId = id
    try {
      const rec = await downloadGet(id).catch(() => null)
      if (rec?.blob && rec.blob.size > 0) return // déjà hors ligne : startDirect le lira depuis IDB
      const res = await fetch(this.srcOf(next), { signal: ctl.signal })
      if (!res.ok) return
      const len = Number(res.headers.get('content-length') || 0)
      if (len > PRELOAD_MAX_BYTES) { ctl.abort(); return }
      const blob = await res.blob()
      if (ctl.signal.aborted || !blob.size || blob.size > PRELOAD_MAX_BYTES) return
      if (this.upcoming()?.id !== id) return // la file a changé (ou le titre a déjà démarré) entre-temps
      this.dropPreload()
      this.preload = { id, url: URL.createObjectURL(blob) }
    } catch { /* réseau / annulation : la transition passera par le chemin normal */ }
    finally { if (this.preloadCtl === ctl) { this.preloadCtl = null; this.preloadingId = '' } }
  }

  /** Reprend le blob préchargé de `id` (propriété transférée à l'appelant). */
  private takePreload(id: string): string {
    if (!this.preload || this.preload.id !== id) return ''
    const url = this.preload.url
    this.preload = null
    return url
  }

  /** Toute action de l'utilisateur sur la lecture ou la file interrompt un fondu en cours. */
  private cancelFade(): void { this.xfade?.cancel() }

  private dropPreload(): void {
    if (this.preload) { URL.revokeObjectURL(this.preload.url); this.preload = null }
  }

  /** Changement de compte / déconnexion : rien du compte précédent ne reste en mémoire. */
  private resetPreload(): void {
    if (this.preloadTimer) { window.clearTimeout(this.preloadTimer); this.preloadTimer = null }
    if (this.preloadCtl) { this.preloadCtl.abort(); this.preloadCtl = null; this.preloadingId = '' }
    this.dropPreload()
  }

  async playTrack(track: Track, queue?: Track[], index = 0, opts?: { startAt?: number; resume?: boolean; keepRadio?: boolean }): Promise<void> {
    this.bootGestureArmed = true
    if (!track || !track.id) { this.toast(tr(this.state.lang, 'toastTrackNotFound')); return }
    // Nouvelle file choisie (playlist, album, mix…) : fin de la radio adaptative.
    if (queue && queue !== this.state.queue && queue !== this.hls.queue && !opts?.keepRadio) this.radio = null
    this.cancelFade()
    this.msPlayingKey = '' // nouvelle source : métadonnées reposées à son premier 'playing'
    this.sleepHalted = false // intention de lecture utilisateur : le crossfade redevient opérant
    const nextQueue = queue ? queue.slice() : (this.state.queue.some((t) => t.id === track.id) ? this.state.queue : (this.state.queue.length && this.state.queue[0].kind !== track.kind ? [track] : [track, ...this.state.queue]))
    const qi = queue ? index : Math.max(0, nextQueue.findIndex((t) => t.id === track.id))
    this.intentPlay = true
    this.notePlayRequest()
    this.hls.active = false
    this.media.pause()
    this.watchdogTries = 0
    this.skipCount = 0
    const startAt = Math.max(0, opts?.startAt || 0)
    this.patch({ queue: nextQueue, current: track, playing: false, currentTime: startAt, duration: track.duration || 0, loadingTrack: track.id, hls: false })
    this.persistQueue()
    this.updateMediaSession()
    if (!opts?.resume) this.api.pushHistory(track) // reprise après incident : pas une nouvelle écoute

    if (this.supportsHls() && nextQueue.length > 1) {
      const started = await this.startHls(qi, { startAt })
      if (started) return
    }
    await this.startDirect(track, startAt)
  }

  private notePlayRequest(): void {
    this.lastPlayRequestAt = Date.now()
    this.resumeBlocked = false
    this.parked = null
  }

  private mayResume(): boolean {
    return mayAutoResume({ now: Date.now(), lastPlayRequestAt: this.lastPlayRequestAt, playing: this.state.playing, intent: this.intentPlay, lastProgressAt: this.lastProgressAt, blocked: this.resumeBlocked })
  }

  // Incident sans écoute en cours (réouverture de l'app, flux expiré, serveur redémarré) :
  // le titre reste affiché, en pause, sans « Reconnexion » ni son. La lecture suivante
  // repart de la même position.
  private park(): void {
    const current = this.state.current
    this.clearStall()
    this.cancelFade()
    this.intentPlay = false
    if (current) this.parked = { id: current.id, at: this.state.currentTime || 0 }
    this.hls.active = false
    try { this.media.pause() } catch { /* noop */ }
    this.media.removeAttribute('src')
    this.patch({ playing: false, loadingTrack: '', hls: false })
  }

  private seekOnLoad(startAt: number): void {
    if (!(startAt > 0.3)) return
    const go = (): void => { try { this.media.currentTime = startAt } catch { /* noop */ } }
    if (this.media.readyState >= 1) go()
    else this.media.addEventListener('loadedmetadata', go, { once: true })
  }

  // Modification de la file pendant la file iOS : la playlist HLS est reconstruite en gardant
  // la position du titre et l'état lecture/pause (avant : reprise depuis 0, même en pause).
  private rebuildHls(index: number): void {
    void this.startHls(index, { startAt: this.state.currentTime || 0, autoplay: this.state.playing })
  }

  private epCleanup: (() => void) | null = null

  private setupEpisode(track: Track): void {
    if (this.epCleanup) { this.epCleanup(); this.epCleanup = null }
    if (track.kind !== 'episode') return
    this.epCleanup = attachEpisodeProgress(this.media, track, this.api, () => this.playNext(false))
  }

  private srcOf(t: Track): string {
    if (t.kind === 'episode') return t.src || ('/podcast/ep/' + encodeURIComponent(t.id.replace(/^ep/, '')))
    return '/musique/dl/' + encodeURIComponent(t.id)
  }

  private applyRateForKind(): void {
    const max = this.state.current?.kind === 'episode' ? 2 : 1.5
    const r = Math.max(0.75, Math.min(max, this.state.rate || 1))
    this.media.playbackRate = r
    this.media.defaultPlaybackRate = r
  }

  private async startDirect(track: Track, startAt = 0): Promise<void> {
    if (!(startAt > 1)) startAt = Math.max(startAt, this.introFor(track.id))
    if (track.kind !== 'episode') this.media.volume = this.effVolume(track.id)
    try {
      // Titre déjà préchargé en mémoire : départ immédiat, aucun aller-retour réseau ni IDB.
      const pre = this.takePreload(track.id)
      if (pre) {
        this.revokeBlob()
        this.blobUrl = pre
        this.media.src = pre
        this.seekOnLoad(startAt)
        this.applyRateForKind()
        this.setupEpisode(track)
        await this.playMedia()
        this.prefetchNext()
        // Le préchargement n'a lieu que sans copie IDB : titre marqué hors ligne mais blob perdu → on le retélécharge.
        if (lireManifest().some((m) => m.id === track.id)) void this.downloadTrack(track)
        return
      }
      const rec = await downloadGet(track.id).catch(() => null)
      if (rec?.blob && rec.blob.size > 0) {
        this.revokeBlob()
        this.blobUrl = URL.createObjectURL(rec.blob)
        this.media.src = this.blobUrl
        this.seekOnLoad(startAt)
        this.patch({ duration: rec.duration || track.duration || 0 })
        await this.playMedia()
        return
      }
      this.revokeBlob()
      this.media.src = this.srcOf(track)
      this.media.load()
      this.seekOnLoad(startAt)
      this.applyRateForKind()
      this.setupEpisode(track)
      this.patch({ loadingTrack: '' })
      await this.playMedia()
      this.prefetchNext()
      if ((!rec || !rec.blob || rec.blob.size === 0) && lireManifest().some((m) => m.id === track.id)) void this.downloadTrack(track)
    } catch (error) {
      this.toast(tr(this.state.lang, 'toastPlaybackImpossible'))
      this.patch({ loadingTrack: '' })
      this.maybeSkip()
      void error
    }
  }

  private async playMedia(): Promise<void> {
    if (!this.bootGestureArmed) { this.patch({ playing: false, loadingTrack: '' }); return }
    try {
      await this.media.play()
      this.patch({ playing: true, loadingTrack: '' })
    } catch {
      this.patch({ playing: false, loadingTrack: '' })
      this.toast(tr(this.state.lang, 'toastTapPlay'))
    }
  }

  private async startHls(index: number, opts: { startAt?: number; autoplay?: boolean } = {}): Promise<boolean> {
    if (!this.state.queue.length) return false
    if (this.state.queue.some((t) => t.kind === 'episode')) return false
    if (Date.now() < this.hls.cooldownUntil) return false
    try {
      const filtree = this.state.queue.filter((t) => t.id)
      if (filtree.length < 2) return false
      const plan = hlsPlan(filtree, index)
      const queue = plan.queue
      index = plan.index
      const durs: number[] = []
      const offsets: number[] = []
      let acc = 0
      for (const t of queue) {
        const d = Math.max(10, Math.round(t.duration || 240))
        offsets.push(acc)
        acc += d
        durs.push(d)
      }
      this.hls = { active: true, queue, durs, offsets, cooldownUntil: 0 }
      const cur = queue[Math.max(0, index)]?.id || ''
      const url = location.origin + '/musique/hls/index.m3u8?ids=' + queue.map((t) => t.id).join(',') + '&durs=' + durs.join(',') + (cur ? '&cur=' + cur : '') + (this.state.smart ? '' : '&norm=0')
      this.media.src = url
      this.media.load()
      const startAt = Math.max(0, Math.min(opts.startAt || 0, (durs[Math.max(0, index)] || 0) - 2))
      const hlsRef = this.hls
      // Position de départ : durées réelles (blancs coupés côté serveur) si déjà lues, sinon
      // estimation, recalée dès que la playlist est lue (seulement si la lecture n'a pas bougé).
      let seekedTo = -1
      const seekStart = () => {
        const target = (hlsRef.offsets[Math.max(0, index)] || 0) + startAt
        try { if (Math.abs(this.media.currentTime - target) > 1) this.media.currentTime = target } catch { /* noop */ }
        seekedTo = target
      }
      this.media.addEventListener('loadedmetadata', seekStart, { once: true })
      void fetch(url, { cache: 'no-store' }).then((r) => r.text()).then((txt) => {
        const parsed = Array.from(txt.matchAll(/#EXTINF:([0-9.]+)/g)).map((m) => Number(m[1]))
        if (this.hls !== hlsRef || parsed.length !== hlsRef.durs.length) return
        const offsets2: number[] = []
        let total = 0
        for (const d of parsed) { offsets2.push(total); total += d }
        const avant = hlsRef.offsets[Math.max(0, index)] || 0
        hlsRef.durs = parsed
        hlsRef.offsets = offsets2
        const apres = offsets2[Math.max(0, index)] || 0
        if (seekedTo >= 0 && Math.abs(apres - avant) > 1 && Math.abs(this.media.currentTime - seekedTo) < 3) seekStart()
      }).catch(() => {})
      this.patch({ current: queue[index] || queue[0], queue, duration: durs[index] || 0, currentTime: startAt, hls: true, loadingTrack: '' })
      // Le titre cliqué garde souvent le même id que `current` : vérification explicite.
      this.checkHlsSegment(queue[index] || queue[0])
      this.updatePositionState()
      this.prefetchNext()
      if (opts.autoplay === false) { this.patch({ playing: false }); return true }
      await this.playMedia()
      return true
    } catch {
      this.hls.active = false
      this.hls.cooldownUntil = Date.now() + 12000
      this.patch({ hls: false })
      return false
    }
  }

  private supportsHls(): boolean {
    if (Date.now() < this.hls.cooldownUntil) return false
    if (IS_IOS) return true
    // Chrome/Android répondent « maybe » sans lecture HLS native : ne réserver la
    // file HLS qu'à Safari (vendor Apple + « probably »), sinon mode direct.
    const safari = typeof navigator !== 'undefined' && navigator.vendor === 'Apple Computer, Inc.'
    if (!safari) return false
    try { return this.media.canPlayType('application/vnd.apple.mpegurl') === 'probably' } catch { return false }
  }

  playNext(auto = false): void {
    if (!auto) this.bootGestureArmed = true
    const queue = this.hls.active ? this.hls.queue : this.state.queue
    if (!queue.length) return
    const idx = this.state.current ? queue.findIndex((t) => t.id === this.state.current?.id) : 0
    let next = idx + 1
    if (next >= queue.length) {
      if (this.state.repeat === 'all') next = 0
      else if (!auto) return
      else { this.patch({ playing: false }); this.media.pause(); return }
    }
    if (this.hls.active) {
      this.media.currentTime = this.hls.offsets[next] || 0
      this.patch({ current: queue[next], currentTime: 0 })
      this.updatePositionState()
      return
    }
    void this.playTrack(queue[next], queue, next)
  }

  playPrev(): void {
    this.bootGestureArmed = true
    if (this.hls.active) {
      const queue = this.hls.queue
      const idx = this.hls.queue.findIndex((t) => t.id === this.state.current?.id)
      const rel = this.media.currentTime - (this.hls.offsets[idx] || 0)
      if (idx <= 0 && rel <= 4) {
        // Fenêtre HLS démarrée au titre choisi : « précédent » doit sortir de la fenêtre.
        const full = this.state.queue
        const fi = Math.max(0, full.findIndex((t) => t.id === this.state.current?.id))
        const cible = fi <= 0 ? full.length - 1 : fi - 1
        void this.playTrack(full[cible], full, cible)
        return
      }
      const target = rel > 4 ? idx : (idx <= 0 ? queue.length - 1 : idx - 1)
      this.media.currentTime = this.hls.offsets[target] || 0
      this.patch({ current: queue[target], currentTime: 0 })
      this.updatePositionState()
      return
    }
    if (this.media.currentTime > 4) { this.cancelFade(); this.media.currentTime = 0; return }
    const queue = this.state.queue
    if (!queue.length) return
    const idx = Math.max(0, queue.findIndex((t) => t.id === this.state.current?.id))
    const target = idx <= 0 ? queue.length - 1 : idx - 1
    void this.playTrack(queue[target], queue, target)
  }

  togglePlay(): void {
    this.bootGestureArmed = true
    const src = this.media.getAttribute('src') || ''
    if (!src || src === SILENT_WAV) {
      if (this.state.queue.length) {
        const first = this.state.current || this.state.queue[0]
        const qi = Math.max(0, this.state.queue.findIndex((t) => t.id === first.id))
        // Titre mis en pause après un incident : on reprend là où il en était.
        const parked = this.parked && this.parked.id === first.id ? this.parked : null
        void this.playTrack(first, this.state.queue, qi, parked ? { startAt: parked.at, resume: true } : undefined)
      }
      return
    }
    if (this.media.paused) { this.intentPlay = true; this.notePlayRequest(); this.sleepHalted = false; void this.playMedia() }
    else { this.intentPlay = false; this.cancelFade(); this.media.pause(); this.patch({ playing: false }) }
  }

  seekRatio(ratio: number): void {
    this.cancelFade()
    const r = Math.max(0, Math.min(1, ratio))
    if (this.hls.active) {
      const idx = Math.max(0, this.hls.queue.findIndex((t) => t.id === this.state.current?.id))
      const off = this.hls.offsets[idx] || 0
      const dur = this.hls.durs[idx] || 1
      try { this.media.currentTime = off + Math.min(dur - 0.35, r * dur) } catch { /* noop */ }
      this.updatePositionState()
      return
    }
    if (Number.isFinite(this.media.duration) && this.media.duration > 0) this.media.currentTime = r * this.media.duration
  }

  setVolume(v: number): void {
    const volume = Math.max(0, Math.min(1, v))
    this.media.volume = this.effVolume(this.state.current?.id, volume)
    storage.set('volume', volume)
    this.patch({ volume })
  }

  cycleRepeat(): void {
    this.cancelFade()
    const next: Repeat = this.state.repeat === 'off' ? 'all' : this.state.repeat === 'all' ? 'one' : 'off'
    storage.set('repeat', next)
    this.patch({ repeat: next })
    this.schedulePreload() // « tout » en fin de file : le 1er titre devient le suivant
  }

  removeFromQueue(index: number): void {
    this.cancelFade()
    const queue = this.state.queue.slice()
    if (index < 0 || index >= queue.length) return
    const wasCurrent = this.state.current?.id === queue[index]?.id
    queue.splice(index, 1)
    let current = this.state.current
    const currentId = current?.id
    let qi = currentId ? queue.findIndex((t) => t.id === currentId) : -1
    if (wasCurrent) {
      qi = Math.min(index, queue.length - 1)
      current = queue[qi] || null
    } else if (qi < 0) qi = 0
    this.patch({ queue, current })
    this.persistQueue()
    if (wasCurrent) {
      if (current && this.state.playing) void this.playTrack(current, queue, qi)
      else if (current) { this.park(); this.parked = null; this.patch({ currentTime: 0 }) } // en pause : le suivant s'affiche, sans démarrer
      else { this.media.pause(); this.patch({ playing: false }) }
    } else if (this.hls.active && current) {
      this.rebuildHls(qi)
    }
  }

  moveQueue(from: number, to: number): void {
    this.cancelFade()
    const queue = this.state.queue.slice()
    if (from === to || from < 0 || to < 0 || from >= queue.length || to >= queue.length) return
    const [track] = queue.splice(from, 1)
    queue.splice(to, 0, track)
    const current = this.state.current
    const qi = current ? queue.findIndex((t) => t.id === current.id) : -1
    this.patch({ queue })
    this.persistQueue()
    if (this.hls.active && qi >= 0) this.rebuildHls(qi)
  }

  toggleShuffle(): void {
    this.cancelFade()
    const shuffle = !this.state.shuffle
    let queue: Track[]
    if (shuffle) { this.preShuffle = this.state.queue.slice(); queue = shuffleArray(this.state.queue) }
    else { queue = this.preShuffle && this.preShuffle.length === this.state.queue.length ? this.preShuffle.slice() : this.state.queue; this.preShuffle = null }
    const current = this.state.current
    const qi = current ? queue.findIndex((t) => t.id === current.id) : -1
    this.patch({ shuffle, queue })
    this.persistQueue()
    if (this.hls.active && qi >= 0) this.rebuildHls(qi)
  }

  clearQueue(): void {
    this.cancelFade()
    const cur = this.state.current
    const queue = cur ? [cur] : []
    this.patch({ queue })
    this.persistQueue()
    if (this.hls.active && cur) this.rebuildHls(0)
  }

  async saveQueueAsPlaylist(name: string): Promise<void> {
    const clean = name.trim()
    if (!clean || !this.state.queue.length) return
    const p = await this.api.createPlaylist(clean)
    await this.api.bulkAddToPlaylist(p.id, this.state.queue)
    await this.loadPlaylists()
    this.toast(tr(this.state.lang, 'toastAdded'))
  }

  setSleep(mode: string): void {
    if (mode !== 'off') this.sleepHalted = false
    const minutes = Number(mode)
    const endsAt = mode !== 'off' && mode !== 'end' && Number.isFinite(minutes) ? Date.now() + minutes * 60000 : 0
    this.patch({ sleep: { mode, endsAt } })
  }

  setCrossfade(sec: number): void {
    storage.set('crossfade', sec)
    this.patch({ crossfade: sec })
  }

  setRate(r: number): void {
    const max = this.state.current?.kind === 'episode' ? 2 : 1.5
    const rate = Math.max(0.75, Math.min(max, r))
    this.media.playbackRate = rate
    this.media.defaultPlaybackRate = rate
    if (this.fadeMedia) { this.fadeMedia.playbackRate = rate; this.fadeMedia.defaultPlaybackRate = rate }
    storage.set('rate', rate)
    this.patch({ rate })
  }

  setSwUpdate(v: boolean): void { this.patch({ swUpdate: v }) }

  seekTo(seconds: number): void {
    this.cancelFade()
    if (this.hls.active) {
      const idx = Math.max(0, this.hls.queue.findIndex((t) => t.id === this.state.current?.id))
      const off = this.hls.offsets[idx] || 0
      const dur = this.hls.durs[idx] || 1
      try { this.media.currentTime = off + Math.max(0, Math.min(dur - 0.35, seconds)) } catch { /* noop */ }
      this.updatePositionState()
      return
    }
    const dur = Number.isFinite(this.media.duration) ? this.media.duration : 0
    if (dur > 0) this.media.currentTime = Math.max(0, Math.min(dur - 0.2, seconds))
  }

  seekBy(delta: number): void {
    const base = this.hls.active ? this.state.currentTime : (this.media.currentTime || 0)
    this.seekTo(base + delta)
  }

  playNextInQueue(track: Track): void {
    this.cancelFade()
    const queue = this.state.queue.slice()
    const idx = this.state.current ? queue.findIndex((t) => t.id === this.state.current?.id) : -1
    queue.splice(idx + 1, 0, track)
    this.patch({ queue })
    this.persistQueue()
    if (this.hls.active) this.rebuildHls(Math.max(0, idx))
    this.toast(tr(this.state.lang, 'toastAdded'))
  }

  enqueue(track: Track): void {
    const queue = [...this.state.queue, track]
    this.patch({ queue })
    this.persistQueue()
    if (this.hls.active) this.rebuildHls(this.currentIndex())
    this.toast(tr(this.state.lang, 'toastAdded'))
  }

  async removeFromPlaylist(playlistId: number | string, track: Track): Promise<void> {
    await this.api.removeFromPlaylist(playlistId, track.id)
    await this.loadPlaylists()
  }

  async startRadio(seed: string): Promise<void> {
    this.bootGestureArmed = true
    const tracks = await this.api.radio(seed, 30)
    if (!tracks.length) { this.toast(tr(this.state.lang, 'error')); return }
    // Le seed est imposé en tête de file (design F6), même si le serveur ne le renvoie pas.
    const seedTrack = this.state.current && this.state.current.id === seed
      ? this.state.current
      : (this.state.queue.find((t) => t.id === seed) || this.state.likes.find((t) => t.id === seed) || { id: seed, title: seed, artist: '' })
    const list = tracks[0] && tracks[0].id === seed ? tracks : [seedTrack, ...tracks.filter((t) => t.id !== seed)]
    this.playRadio(seed, list)
  }

  async downloadTrack(track: Track): Promise<void> {
    if (this.state.downloads.some((d) => d.id === track.id && !d.missing) || this.state.downloading[track.id]) return
    this.patch({ downloading: { ...this.state.downloading, [track.id]: true } })
    try {
      const res = await fetch(this.srcOf(track), { cache: 'no-store' })
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const total = Number(res.headers.get('Content-Length')) || 0
      let blob: Blob
      if (res.body && total > 0) {
        const reader = res.body.getReader()
        const chunks: BlobPart[] = []
        let recu = 0
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (value) {
            chunks.push(value)
            recu += value.length
            this.patch({ downloadProgress: { ...this.state.downloadProgress, [track.id]: Math.min(99, Math.round((recu / total) * 100)) } })
          }
        }
        blob = new Blob(chunks, { type: res.headers.get('Content-Type') || 'audio/mp4' })
      } else {
        blob = await res.blob()
      }
      const rec: DownloadRecord = {
        id: track.id, title: track.title, artist: track.artist, thumb: track.thumb,
        duration: track.duration, blob, addedAt: Date.now(),
      }
      await downloadPut(rec)
      const downloads = await downloadAll()
      this.patch({ downloads })
      this.toast(tr(this.state.lang, 'toastDownloaded'))
    } catch {
      this.toast(tr(this.state.lang, 'toastDownloadImpossible'))
    } finally {
      const next = { ...this.state.downloading }
      delete next[track.id]
      const prog = { ...this.state.downloadProgress }
      delete prog[track.id]
      this.patch({ downloading: next, downloadProgress: prog })
    }
  }

  async removeDownload(id: string): Promise<void> {
    await downloadDel(id)
    this.patch({ downloads: await downloadAll() })
    this.toast(tr(this.state.lang, 'toastRemoved'))
  }

  // ---------- media ----------
  private bindMedia(): void {
    this.media.addEventListener('timeupdate', () => {
      if (!this.media.getAttribute('src')) return // source retirée (pause après incident) : position figée
      const pos = this.media.currentTime || 0
      if (Math.abs(pos - this.progressPos) > 0.05) { this.progressPos = pos; this.lastProgressAt = Date.now() }
      if (this.hls.active) {
        const t = this.media.currentTime || 0
        let idx = 0
        for (let i = 0; i < this.hls.offsets.length; i++) if (t >= this.hls.offsets[i]) idx = i
        const off = this.hls.offsets[idx] || 0
        const dur = this.hls.durs[idx] || 1
        const rel = Math.max(0, Math.min(dur, t - off))
        const current = this.hls.queue[idx] || this.state.current
        if (current && current.id !== this.state.current?.id) {
          // Passage naturel (aucun saut demandé) : les titres traversés pendant que l'app dormait
          // ont été joués en entier.
          if (!this.tracker.jumping) {
            const prevIdx = this.hls.queue.findIndex((t) => t.id === this.state.current?.id)
            this.advanceNatural = true
            this.crossedTracks = prevIdx >= 0 && idx > prevIdx + 1 ? this.hls.queue.slice(prevIdx + 1, idx).map((t, k) => ({ ...t, duration: this.hls.durs[prevIdx + 1 + k] || t.duration })) : []
          }
          this.api.pushHistory(current)
          this.patch({ current, currentTime: rel, duration: dur, hls: true })
          this.updateMediaSession()
          this.updatePositionState()
          this.prefetchNext()
          if ('mediaSession' in navigator) { try { navigator.mediaSession.playbackState = 'playing' } catch { /* noop */ } }
          return
        }
        this.patch({ current, currentTime: rel, duration: dur, hls: true })
        if (!this.media.paused && current) this.tracker.progress(current, rel, dur)
        this.updatePositionState()
        if (this.watchdogTries > 0) this.watchdogTries = 0
        return
      }
      const duration = Number.isFinite(this.media.duration) ? this.media.duration : (this.state.current?.duration || 0)
      this.patch({ currentTime: this.media.currentTime, duration })
      if (!this.media.paused && this.state.current) this.tracker.progress(this.state.current, this.media.currentTime || 0, duration)
      this.checkOutro()
      this.updatePositionState()
    })
    // Tout déplacement de la tête de lecture (recherche, suivant en file iOS, reprise) : pas d'écoute créditée.
    this.media.addEventListener('seeking', () => this.tracker.jump())
    window.addEventListener('pagehide', () => this.tracker.flush())
    // Retour dans l'app : si la lecture n'a pas avancé pendant une longue absence (iOS l'a
    // figée ou coupée), on ne la relance pas toute seule ; elle reste en pause.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { this.hiddenAt = Date.now(); this.hiddenPos = this.media.currentTime || 0; this.tracker.flush(); return }
      if (!this.hiddenAt) return
      const progressed = this.lastProgressAt > this.hiddenAt || Math.abs((this.media.currentTime || 0) - this.hiddenPos) > 1
      const awayMs = Date.now() - this.hiddenAt
      this.hiddenAt = 0
      if (!frozenWhileAway({ awayMs, progressed })) return
      this.resumeBlocked = true
      if (this.state.playing || this.stallTimer) this.park()
    })
    const arm = () => { this.bootGestureArmed = true }
    document.addEventListener('pointerdown', arm, { once: true })
    document.addEventListener('keydown', arm, { once: true })
    this.media.addEventListener('play', () => { if (this.media.getAttribute('src') === SILENT_WAV) return; if (!this.bootGestureArmed) { this.media.pause(); this.patch({ playing: false }); return } this.patch({ playing: true }); this.prefetchNext(); if ('mediaSession' in navigator) { try { navigator.mediaSession.playbackState = 'playing' } catch { /* noop */ } } this.updatePositionState() })
    this.media.addEventListener('pause', () => { this.patch({ playing: false }); if ('mediaSession' in navigator) { try { navigator.mediaSession.playbackState = 'paused' } catch { /* noop */ } } this.updatePositionState() })
    this.media.addEventListener('playing', () => {
      this.patch({ playing: true, loadingTrack: '' }); this.clearStall()
      if (this.media.getAttribute('src') === SILENT_WAV) return
      // WebKit peut perdre les métadonnées posées avant le chargement : on les repose une fois par titre.
      const id = this.state.current?.id || ''
      if (id && id !== this.msPlayingKey) { this.msPlayingKey = id; this.updateMediaSession(true) }
    })
    this.media.addEventListener('waiting', () => this.armStall())
    this.media.addEventListener('stalled', () => this.armStall())
    this.media.addEventListener('ended', () => {
      if (this.media.getAttribute('src') === SILENT_WAV) return // fin du son muet de déverrouillage
      if (this.xfade?.takeOverEnded()) return // fondu en cours : le secondaire prend le relais
      if (this.hls.active) {
        if (this.state.repeat === 'all') { this.media.currentTime = 0; void this.media.play() }
        else if (this.state.repeat === 'one') { this.media.currentTime = this.hls.offsets[this.currentIndex()] || 0; void this.media.play() }
        else this.patch({ playing: false })
        return
      }
      if (this.state.repeat === 'one') { this.media.currentTime = 0; void this.media.play(); return }
      this.advanceNatural = true
      this.playNext(true)
    })
    this.media.addEventListener('error', () => this.onMediaError())
  }

  private currentIndex(): number {
    const list = this.hls.active ? this.hls.queue : this.state.queue
    return Math.max(0, list.findIndex((t) => t.id === this.state.current?.id))
  }

  private onMediaError(): void {
    const src = this.media.getAttribute('src') || ''
    // Son muet de déverrouillage (1er toucher après réouverture) ou source déjà retirée :
    // rien à « reconnecter ». Avant, cette erreur relançait le dernier titre.
    if (!src || src === SILENT_WAV) return
    if (!this.mayResume()) { this.park(); return }
    if (this.hls.active) {
      this.hls.active = false
      this.hls.cooldownUntil = Date.now() + 12000
      this.patch({ hls: false })
      const current = this.state.current
      if (current) void this.startDirect(current)
      return
    }
    this.watchdogTries += 1
    if (this.watchdogTries <= 1 && this.state.current) {
      this.toast(tr(this.state.lang, 'toastReconnecting'))
      void this.startDirect(this.state.current)
      return
    }
    this.toast(tr(this.state.lang, 'toastUnavailableNext'))
    this.maybeSkip()
  }

  private maybeSkip(): void {
    if (this.skipCount >= 5) { this.toast(tr(this.state.lang, 'toastPlaybackImpossible')); return }
    if (this.state.queue.length < 2) return
    this.skipCount += 1
    window.setTimeout(() => this.playNext(true), 600)
  }

  private armStall(): void {
    if (this.stallTimer || !this.intentPlay || this.media.paused) return
    const pos = this.media.currentTime
    this.stallTimer = window.setTimeout(() => {
      this.stallTimer = null
      if (this.media.paused || !this.intentPlay) return
      if (Math.abs(this.media.currentTime - pos) > 0.3) { this.armStall(); return }
      if (!this.mayResume()) { this.park(); return }
      if (this.hls.active) { this.media.currentTime = this.media.currentTime + 0.01; return }
      const current = this.state.current
      if (!current) return
      this.toast(tr(this.state.lang, 'toastReconnecting'))
      try { this.media.currentTime = pos } catch { /* noop */ }
      this.media.src = this.srcOf(current) + '?r=' + Date.now()
      void this.playMedia()
    }, 9000)
  }

  private clearStall(): void {
    if (this.stallTimer) { window.clearTimeout(this.stallTimer); this.stallTimer = null }
  }

  // HEAD déjà envoyés (le serveur garde le titre résolu en cache) : un seul par titre.
  private prefetched = new Set<string>()

  private prefetchNext(): void {
    const list = this.hls.active ? this.hls.queue : this.state.queue
    const idx = this.currentIndex()
    if (this.prefetched.size > 200) this.prefetched.clear()
    for (let k = 1; k <= 2; k++) {
      const next = list[idx + k]
      if (!next?.id || this.prefetched.has(next.id) || this.preload?.id === next.id) continue
      this.prefetched.add(next.id)
      fetch(this.srcOf(next), { method: 'HEAD' }).catch(() => { this.prefetched.delete(next.id) })
    }
  }

  private revokeBlob(): void {
    if (this.blobUrl) { URL.revokeObjectURL(this.blobUrl); this.blobUrl = '' }
  }

  private revokeFadeBlob(): void {
    if (this.fadeBlobUrl) { URL.revokeObjectURL(this.fadeBlobUrl); this.fadeBlobUrl = '' }
  }

  // Déverrouillage audio iOS au premier contact. Ne doit jamais voler le premier « play » :
  // inutile si un vrai titre est déjà chargé, et on ne nettoie que si le son muet est
  // toujours la source (sinon le clic a déjà lancé un titre entre-temps).
  private unlock = (): void => {
    try {
      if (this.media.getAttribute('src')) return
      this.media.src = SILENT_WAV
      void this.media.play().then(() => {
        if (this.media.getAttribute('src') !== SILENT_WAV) return
        this.media.pause(); this.media.removeAttribute('src'); this.media.load()
      }).catch(() => {})
    } catch { /* noop */ }
  }

  private updatePositionState(): void {
    if (!('mediaSession' in navigator)) return
    const session = navigator.mediaSession as MediaSession & { setPositionState?: (state: { duration: number; position: number; playbackRate?: number }) => void }
    if (typeof session.setPositionState !== 'function') return
    let duration: number
    let position: number
    if (this.hls.active) {
      const idx = Math.max(0, this.hls.queue.findIndex((t) => t.id === this.state.current?.id))
      duration = this.hls.durs[idx] || 0
      position = this.state.currentTime
    } else {
      duration = Number.isFinite(this.media.duration) ? this.media.duration : (this.state.duration || 0)
      position = this.media.currentTime || 0
    }
    if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(position)) return
    try {
      session.setPositionState({
        duration,
        position: Math.max(0, Math.min(position, duration)),
        playbackRate: this.media.playbackRate || 1,
      })
    } catch { /* Safari can reject transient states */ }
  }

  /**
   * Écran verrouillé / centre de contrôle. `force` réapplique les métadonnées même sans
   * changement de titre : WebKit (iOS) peut les oublier au chargement d'une nouvelle source,
   * on les repose donc au premier 'playing' de chaque titre.
   */
  private updateMediaSession(force = false): void {
    const t = this.state.current
    const key = t ? [t.id, t.title, t.artist || '', t.kind || '', t.thumb || ''].join('\u0001') : ''
    if (!force && key === this.msKey) return
    this.msKey = key
    syncDocumentTitle(t)
    if (!('mediaSession' in navigator)) return
    const ms = navigator.mediaSession
    if (!t) { try { ms.metadata = null } catch { /* noop */ } return }
    const episode = t.kind === 'episode'
    try {
      ms.metadata = new MediaMetadata({
        title: t.title || 'Sonora',
        artist: t.artist || (episode ? t.showTitle || '' : ''),
        album: episode ? t.showTitle || '' : '',
        artwork: mediaArtwork(t, document.baseURI, isArtMissing(t.id)),
      })
    } catch { /* noop */ }
    const set = (action: MediaSessionAction, handler: MediaSessionActionHandler | null): void => {
      try { ms.setActionHandler(action, handler) } catch { /* action non prise en charge */ }
    }
    set('play', () => { if (this.media.paused) this.togglePlay() })
    set('pause', () => { if (!this.media.paused) this.togglePlay() })
    set('nexttrack', () => this.playNext(false))
    set('previoustrack', () => this.playPrev())
    set('seekto', (d) => { if (typeof d.seekTime === 'number' && Number.isFinite(d.seekTime)) this.seekTo(d.seekTime) })
    const seek = wantsSeekButtons(t)
    set('seekbackward', seek ? (d) => this.seekBy(-(d.seekOffset || 15)) : null)
    set('seekforward', seek ? (d) => this.seekBy(d.seekOffset || 30) : null)
  }

  setLang(lang: Lang): void {
    storage.set('lang', lang)
    document.documentElement.lang = lang
    this.patch({ lang })
  }

  canHls(): boolean { return this.supportsHls() }

  timeLabel(sec: number): string { return fmt(sec) }
}

export function shuffleArray<T>(list: T[]): T[] {
  const a = list.slice()
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] }
  return a
}

export const engine = new PlayerEngine()
export type { Track }
