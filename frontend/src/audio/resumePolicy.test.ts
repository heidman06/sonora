import { describe, expect, it } from 'vitest'
import { AWAY_MS, frozenWhileAway, mayAutoResume, RECENT_REQUEST_MS, type ResumeState } from './resumePolicy'

const T = 10_000_000
const HIER = T - 3_600_000
const base: ResumeState = { now: T, lastPlayRequestAt: HIER, playing: true, intent: true, lastProgressAt: T - 500, blocked: false }

describe('mayAutoResume', () => {
  it('écoute en cours (coupure réseau en arrière-plan) : reprise', () => {
    expect(mayAutoResume(base)).toBe(true)
  })

  it("mis en pause par l'utilisateur puis réouverture de l'app : jamais de reprise", () => {
    expect(mayAutoResume({ ...base, playing: false, intent: false, lastProgressAt: HIER })).toBe(false)
    // même si l'incident suit la pause de près, ou si le titre venait d'être lancé
    expect(mayAutoResume({ ...base, playing: false, intent: false, lastProgressAt: T - 2000 })).toBe(false)
    expect(mayAutoResume({ ...base, playing: false, intent: false, lastPlayRequestAt: T - 3000 })).toBe(false)
  })

  it('en pause depuis longtemps (lecture coupée par le système) : pas de reprise', () => {
    expect(mayAutoResume({ ...base, playing: false, lastProgressAt: HIER })).toBe(false)
  })

  it("« pause » système émise juste avant l'erreur pendant l'écoute : reprise", () => {
    expect(mayAutoResume({ ...base, playing: false, lastProgressAt: T - 3000 })).toBe(true)
  })

  it("lecture figée retrouvée au retour dans l'app : pas de reprise", () => {
    expect(mayAutoResume({ ...base, blocked: true })).toBe(false)
  })

  it("titre lancé à l'instant (incident au démarrage) : reprise même avant le premier « play »", () => {
    expect(mayAutoResume({ ...base, lastPlayRequestAt: T - 2000, playing: false, intent: true, blocked: true })).toBe(true)
    expect(mayAutoResume({ ...base, lastPlayRequestAt: T - RECENT_REQUEST_MS, playing: false, lastProgressAt: HIER })).toBe(false)
  })
})

describe('frozenWhileAway', () => {
  it('longue absence sans progression : figée', () => {
    expect(frozenWhileAway({ awayMs: AWAY_MS + 1, progressed: false })).toBe(true)
  })

  it('musique qui a continué en arrière-plan, ou absence courte : rien à faire', () => {
    expect(frozenWhileAway({ awayMs: 3_600_000, progressed: true })).toBe(false)
    expect(frozenWhileAway({ awayMs: 5000, progressed: false })).toBe(false)
  })
})
