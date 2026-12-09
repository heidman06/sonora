// Récap mensuel : libellés et image partageable (canvas, sans dépendance).
import type { Lang, Recap } from './types'
import { tr } from './i18n'

const LOCALE: Record<Lang, string> = { fr: 'fr-FR', en: 'en-GB', es: 'es-ES' }

/** « Décembre 2026 » à partir de « 2026-12 ». */
export function monthLabel(lang: Lang, ym: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(ym || '')
  if (!m) return ym || ''
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 15))
  const s = d.toLocaleDateString(LOCALE[lang] || 'en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  return s.charAt(0).toUpperCase() + s.slice(1)
}

export function slotLabel(lang: Lang, key?: string | null): string {
  const map: Record<string, string> = { matin: 'slotMatin', aprem: 'slotAprem', soir: 'slotSoir', nuit: 'slotNuit' }
  return key && map[key] ? tr(lang, map[key]) : ''
}

/** Part des écoutes mesurées allées au bout (null si trop peu de mesures pour être parlant). */
export function finishedShare(r: Pick<Recap, 'ecoute'>): number | null {
  const e = r.ecoute
  if (!e || e.mesures < 10) return null
  return Math.round((e.finis / e.mesures) * 100)
}

export function dayLabel(lang: Lang, date: string): string {
  const t = Date.parse(date + 'T12:00:00Z')
  if (!Number.isFinite(t)) return date
  return new Date(t).toLocaleDateString(LOCALE[lang] || 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
}

function fit(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text
  let t = text
  while (t.length > 1 && ctx.measureText(t + '…').width > max) t = t.slice(0, -1)
  return t + '…'
}

/** Image 1080×1350 du récap (PNG). null si le canvas n'est pas disponible. */
export async function recapImage(r: Recap, lang: Lang): Promise<Blob | null> {
  const W = 1080, H = 1350
  const c = document.createElement('canvas')
  c.width = W; c.height = H
  const ctx = c.getContext('2d')
  if (!ctx) return null
  const font = (w: number, px: number) => w + ' ' + px + 'px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
  const g = ctx.createLinearGradient(0, 0, W, H)
  g.addColorStop(0, '#141418'); g.addColorStop(0.55, '#1d1a22'); g.addColorStop(1, '#3a1626')
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H)
  const halo = ctx.createRadialGradient(W * 0.85, H * 0.12, 10, W * 0.85, H * 0.12, 520)
  halo.addColorStop(0, 'rgba(255, 77, 130, 0.35)'); halo.addColorStop(1, 'rgba(255, 77, 130, 0)')
  ctx.fillStyle = halo; ctx.fillRect(0, 0, W, H)
  const X = 88
  ctx.fillStyle = 'rgba(255,255,255,0.6)'; ctx.font = font(600, 36)
  ctx.fillText(tr(lang, 'recapShareTitle'), X, 150)
  ctx.fillStyle = '#ffffff'; ctx.font = font(800, 64)
  ctx.fillText(fit(ctx, monthLabel(lang, r.month), W - 2 * X), X, 230)
  ctx.fillStyle = '#ff4d82'; ctx.font = font(800, 190)
  ctx.fillText(String(r.totals.minutes), X - 6, 450)
  ctx.fillStyle = 'rgba(255,255,255,0.78)'; ctx.font = font(600, 40)
  ctx.fillText(tr(lang, 'recapMinutes'), X, 510)
  let y = 620
  const top = r.topArtists[0]
  if (top) {
    ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.font = font(600, 32)
    ctx.fillText(tr(lang, 'recapTopArtist'), X, y)
    ctx.fillStyle = '#ffffff'; ctx.font = font(800, 58)
    ctx.fillText(fit(ctx, top.artist, W - 2 * X), X, y + 66)
    y += 140
  }
  if (r.topTracks.length) {
    ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.font = font(600, 32)
    ctx.fillText(tr(lang, 'recapTopTracks'), X, y)
    y += 56
    r.topTracks.slice(0, 3).forEach((t, i) => {
      ctx.fillStyle = '#ff4d82'; ctx.font = font(800, 40)
      ctx.fillText(String(i + 1), X, y)
      ctx.fillStyle = '#ffffff'; ctx.font = font(700, 40)
      ctx.fillText(fit(ctx, t.title, W - 2 * X - 70), X + 60, y)
      ctx.fillStyle = 'rgba(255,255,255,0.6)'; ctx.font = font(500, 30)
      ctx.fillText(fit(ctx, t.artist, W - 2 * X - 70), X + 60, y + 40)
      y += 100
    })
  }
  const pills: string[] = []
  if (r.newArtists) pills.push(r.newArtists + ' ' + tr(lang, 'recapNewArtists'))
  if (r.streak > 1) pills.push(r.streak + ' ' + tr(lang, 'recapStreak'))
  if (r.slot) pills.push(tr(lang, 'recapSlot') + ' : ' + slotLabel(lang, r.slot.key))
  ctx.font = font(600, 30)
  let px = X
  let py = Math.max(y + 20, H - 230)
  for (const p of pills) {
    const w = ctx.measureText(p).width + 48
    if (px + w > W - X) { px = X; py += 74 }
    ctx.fillStyle = 'rgba(255,255,255,0.1)'
    ctx.beginPath()
    const rr = 28
    ctx.moveTo(px + rr, py - 44); ctx.arcTo(px + w, py - 44, px + w, py + 12, rr); ctx.arcTo(px + w, py + 12, px, py + 12, rr)
    ctx.arcTo(px, py + 12, px, py - 44, rr); ctx.arcTo(px, py - 44, px + w, py - 44, rr); ctx.closePath(); ctx.fill()
    ctx.fillStyle = '#ffffff'
    ctx.fillText(p, px + 24, py - 4)
    px += w + 16
  }
  ctx.fillStyle = 'rgba(255,255,255,0.45)'; ctx.font = font(700, 34)
  ctx.fillText('Sonora', X, H - 70)
  return await new Promise<Blob | null>((res) => { try { c.toBlob((b) => res(b), 'image/png') } catch { res(null) } })
}
