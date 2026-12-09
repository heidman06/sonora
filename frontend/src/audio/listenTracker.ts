// Écoute réelle : secondes vraiment écoutées de chaque titre, envoyées au serveur.
// - Progression naturelle (y compris pendant que JS dort, écran verrouillé) : comptée.
// - Saut demandé (seek, suivant, autre titre) : la progression qui suit ne compte pas.
// - Envois : au franchissement de 30 s et de 80 %, puis au changement de titre (définitif).
//   Page cachée : envoi seulement si ≥ 30 s (une pause suivie d'une fermeture n'est pas un « zap »).

export type ListenKind = 'zap' | 'fini' | 'partiel'

export interface ListenTrack { id: string; title?: string; artist?: string; duration?: number; kind?: string }

export interface ListenSink {
  send(t: { id: string; title: string; artist: string }, seconds: number, duration: number, final: boolean): void
  /** Bilan définitif d'un titre quitté (radio adaptative). natural = fin/enchaînement sans action. */
  final?(t: { id: string; artist: string }, kind: ListenKind, natural: boolean): void
}

interface Cur { id: string; title: string; artist: string; dur: number; acc: number; last: number; sent: number; s30: boolean; s80: boolean }

export const ZAP_S = 30

export function classify(seconds: number, duration: number): ListenKind {
  if (seconds < ZAP_S && (duration <= 0 || seconds < duration * 0.5)) return 'zap'
  if (duration > 0 && seconds >= duration * 0.8) return 'fini'
  return 'partiel'
}

export class ListenTracker {
  private cur: Cur | null = null
  private jumpPending = false
  constructor(private sink: ListenSink) {}

  /** Un saut va avoir lieu / vient d'avoir lieu (événement 'seeking') : pas de crédit. */
  jump(): void { this.jumpPending = true }
  get jumping(): boolean { return this.jumpPending }
  get currentId(): string { return this.cur?.id || '' }
  get seconds(): number { return this.cur?.acc || 0 }

  private open(t: ListenTrack): void {
    this.cur = { id: t.id, title: t.title || '', artist: t.artist || '', dur: Math.max(0, t.duration || 0), acc: 0, last: -1, sent: 0, s30: false, s80: false }
  }

  /** Position relative du titre courant pendant la lecture (timeupdate). */
  progress(t: ListenTrack, rel: number, dur: number): void {
    if (!t?.id || t.kind === 'episode' || !Number.isFinite(rel)) return
    if (!this.cur || this.cur.id !== t.id) this.open(t)
    const c = this.cur as Cur
    if (dur > 0 && Number.isFinite(dur)) c.dur = dur
    if (this.jumpPending || c.last < 0) {
      // Premier repère (ou après un saut) : seul un départ du tout début compte.
      if (!this.jumpPending && c.last < 0 && rel < 3) c.acc += Math.max(0, rel)
      this.jumpPending = false
      c.last = rel
      return
    }
    const delta = rel - c.last
    c.last = rel
    if (delta > 0 && delta < 900) c.acc = c.dur > 0 ? Math.min(c.dur, c.acc + delta) : c.acc + delta
    this.checkpoints()
  }

  private checkpoints(): void {
    const c = this.cur
    if (!c) return
    if (!c.s30 && c.acc >= ZAP_S) { c.s30 = true; this.emit(c, false) }
    if (!c.s80 && c.dur > 0 && c.acc >= c.dur * 0.8) { c.s80 = true; this.emit(c, false) }
  }

  private emit(c: Cur, final: boolean): void {
    const s = Math.round(c.acc)
    if (!final && s <= c.sent) return
    c.sent = Math.max(c.sent, s)
    this.sink.send({ id: c.id, title: c.title, artist: c.artist }, s, Math.round(c.dur), final)
  }

  /**
   * Nouveau titre courant. natural : l'ancien s'est terminé seul (fin, fondu, file iOS).
   * crossed : titres entièrement joués entre-temps sans que l'app tourne (file iOS, écran verrouillé).
   */
  change(next: ListenTrack | null, opts: { natural?: boolean; crossed?: ListenTrack[] } = {}): void {
    const c = this.cur
    const nextId = next && next.kind !== 'episode' ? next.id : ''
    if (c && c.id !== nextId) {
      // Fin naturelle : la fin du titre depuis le dernier repère compte (JS endormi écran verrouillé,
      // fondu enchaîné, blanc final coupé). Après un saut sans repère, rien n'est ajouté.
      if (opts.natural && c.dur > 0 && !this.jumpPending) c.acc = Math.min(c.dur, c.acc + Math.max(0, c.dur - Math.max(0, c.last)))
      this.emit(c, true)
      this.sink.final?.({ id: c.id, artist: c.artist }, classify(c.acc, c.dur), !!opts.natural)
      this.cur = null
    }
    for (const t of opts.crossed || []) {
      if (!t?.id || t.kind === 'episode' || !(t.duration && t.duration > 0)) continue
      this.sink.send({ id: t.id, title: t.title || '', artist: t.artist || '' }, Math.round(t.duration), Math.round(t.duration), true)
    }
    if (nextId && (!this.cur || this.cur.id !== nextId)) this.open(next as ListenTrack)
    // Le saut qui a mené ici (seek de file iOS, nouvelle source) ne doit pas créditer le nouveau titre.
    if (!opts.natural) this.jumpPending = true
  }

  /** Page cachée / fermée : envoi intermédiaire seulement au-delà du seuil de zap. */
  flush(): void {
    const c = this.cur
    if (c && c.acc >= ZAP_S) this.emit(c, false)
  }
}
