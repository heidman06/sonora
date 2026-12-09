import { describe, expect, it } from 'vitest'
import { ListenTracker, classify, ZAP_S, type ListenKind } from './listenTracker'

type Sent = { id: string; s: number; d: number; final: boolean }
type Fin = { id: string; kind: ListenKind; natural: boolean }

function banc() {
  const sent: Sent[] = []
  const finals: Fin[] = []
  const tr = new ListenTracker({
    send: (t, s, d, final) => sent.push({ id: t.id, s, d, final }),
    final: (t, kind, natural) => finals.push({ id: t.id, kind, natural }),
  })
  return { tr, sent, finals }
}
const A = { id: 'AAAAAAAAAAA', title: 'A', artist: 'X', duration: 200 }
const B = { id: 'BBBBBBBBBBB', title: 'B', artist: 'Y', duration: 180 }
const C = { id: 'CCCCCCCCCCC', title: 'C', artist: 'Z', duration: 150 }
/** Lecture continue de `from` à `to` (timeupdate ~ toutes les 0,25 s). */
function joue(tr: ListenTracker, t: typeof A, from: number, to: number) {
  for (let x = from; x <= to + 1e-9; x += 0.25) tr.progress(t, x, t.duration)
}

describe('classify', () => {
  it('zap / partiel / fini, alignés sur le serveur', () => {
    expect(ZAP_S).toBe(30)
    expect(classify(10, 200)).toBe('zap')
    expect(classify(10, 0)).toBe('zap')
    expect(classify(25, 40)).toBe('partiel')
    expect(classify(100, 200)).toBe('partiel')
    expect(classify(160, 200)).toBe('fini')
  })
})

describe('ListenTracker', () => {
  it('lecture continue : envois à 30 s et 80 %, bilan définitif au changement', () => {
    const { tr, sent, finals } = banc()
    tr.change(A, { natural: true })
    joue(tr, A, 0, 170)
    expect(sent.map((x) => [x.s, x.final])).toEqual([[30, false], [160, false]])
    tr.change(B, { natural: false })
    expect(sent[sent.length - 1]).toEqual({ id: A.id, s: 170, d: 200, final: true })
    expect(finals).toEqual([{ id: A.id, kind: 'fini', natural: false }])
  })

  it('zap : suivant après 8 s → bilan zap, pas d\'envoi intermédiaire', () => {
    const { tr, sent, finals } = banc()
    tr.change(A)
    tr.progress(A, 0, 200) // premier repère après le saut (nouvelle source) : pas de crédit
    joue(tr, A, 0, 8)
    tr.change(B)
    expect(sent).toEqual([{ id: A.id, s: 8, d: 200, final: true }])
    expect(finals[0].kind).toBe('zap')
  })

  it('recherche dans le titre : la partie sautée ne compte pas', () => {
    const { tr, sent } = banc()
    tr.change(A, { natural: true })
    joue(tr, A, 0, 10)
    tr.jump() // 'seeking'
    joue(tr, A, 150, 160)
    tr.change(B)
    expect(sent[sent.length - 1].s).toBe(20)
  })

  it('fin naturelle : seul le reste depuis le dernier repère est ajouté', () => {
    const { tr, sent, finals } = banc()
    tr.change(A, { natural: true })
    joue(tr, A, 0, 60)
    // JS endormi (écran verrouillé) jusqu'à la fin : le titre est allé au bout.
    tr.change(B, { natural: true })
    expect(sent[sent.length - 1]).toEqual({ id: A.id, s: 200, d: 200, final: true })
    expect(finals[0]).toEqual({ id: A.id, kind: 'fini', natural: true })
  })

  it('saut près de la fin puis fin naturelle : pas « fini »', () => {
    const { tr, sent, finals } = banc()
    tr.change(A, { natural: true })
    joue(tr, A, 0, 10)
    tr.jump()
    tr.progress(A, 195, 200)
    joue(tr, A, 195.25, 199)
    tr.change(B, { natural: true })
    expect(sent[sent.length - 1].s).toBe(15)
    expect(finals[0].kind).toBe('zap')
  })

  it('saut sans repère puis fin naturelle : rien d\'ajouté', () => {
    const { tr, sent } = banc()
    tr.change(A, { natural: true })
    joue(tr, A, 0, 40)
    tr.jump()
    tr.change(B, { natural: true })
    expect(sent[sent.length - 1].s).toBe(40)
  })

  it('progression figée (JS endormi) puis reprise : le temps écoulé compte', () => {
    const { tr, sent } = banc()
    tr.change(A, { natural: true })
    joue(tr, A, 0, 5)
    tr.progress(A, 125, 200) // réveil 2 min plus tard, lecture continue
    expect(tr.seconds).toBe(125)
    expect(sent.map((x) => x.s)).toEqual([125])
  })

  it('titres traversés pendant le sommeil (file iOS) envoyés comme écoutés en entier', () => {
    const { tr, sent } = banc()
    tr.change(A, { natural: true })
    joue(tr, A, 0, 50)
    tr.change(C, { natural: true, crossed: [B, { id: 'ep000000000', kind: 'episode', duration: 900 }, { id: 'DDDDDDDDDDD', duration: 0 }] })
    expect(sent.filter((x) => x.final).map((x) => [x.id, x.s])).toEqual([[A.id, 200], [B.id, 180]])
  })

  it('page cachée : envoi seulement au-delà de 30 s, jamais deux fois la même valeur', () => {
    const { tr, sent } = banc()
    tr.change(A, { natural: true })
    joue(tr, A, 0, 12)
    tr.flush()
    expect(sent).toEqual([])
    joue(tr, A, 12.25, 45)
    tr.flush()
    tr.flush()
    expect(sent.map((x) => x.s)).toEqual([30, 45])
  })

  it('épisodes de podcast ignorés', () => {
    const { tr, sent } = banc()
    const ep = { id: 'ep123456789', kind: 'episode', duration: 900 }
    tr.change(ep, { natural: true })
    joue(tr, { ...A, id: ep.id, kind: 'episode' } as typeof A, 0, 60)
    tr.change(B)
    expect(sent).toEqual([])
  })

  it('même titre rejoué (repeat) : pas de bilan intermédiaire', () => {
    const { tr, finals } = banc()
    tr.change(A, { natural: true })
    joue(tr, A, 0, 20)
    tr.change(A, { natural: true })
    expect(finals).toEqual([])
  })
})
