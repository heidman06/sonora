// File iOS (HLS) : un titre que le serveur ne peut pas obtenir (vidéo bloquée ou supprimée)
// est servi en silence de la durée annoncée, pour garder les repères de la file. Sans ce
// contrôle, la barre avance sur un titre muet. Le serveur expose l'état du segment sur
// /musique/hls/etat/<id> : { pret, silence } (la requête attend une génération en cours).

export interface SegmentState { pret?: boolean; silence?: boolean }

export type WatchResult = 'silence' | 'pret' | 'abandon' | 'inconnu'

export interface WatchOptions {
  fetchState: (id: string) => Promise<SegmentState | null>
  /** Faux dès que le titre n'est plus en cours (passage manuel, autre file…). */
  still: () => boolean
  onSilence: () => void
  wait?: (ms: number) => Promise<void>
  tries?: number
  intervalMs?: number
}

export async function watchHlsSegment(id: string, o: WatchOptions): Promise<WatchResult> {
  const wait = o.wait || ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const tries = o.tries ?? 5
  for (let n = 0; n < tries; n++) {
    if (n > 0) await wait(o.intervalMs ?? 5000)
    if (!o.still()) return 'abandon'
    let st: SegmentState | null = null
    try { st = await o.fetchState(id) } catch { st = null }
    if (!o.still()) return 'abandon'
    if (st?.silence) { o.onSilence(); return 'silence' }
    if (st?.pret) return 'pret'
  }
  return 'inconnu'
}

export async function fetchSegmentState(id: string): Promise<SegmentState | null> {
  const r = await fetch(location.origin + '/musique/hls/etat/' + encodeURIComponent(id), { cache: 'no-store' })
  if (!r.ok) return null
  return (await r.json()) as SegmentState
}
