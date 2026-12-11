import { describe, expect, it } from 'vitest'
import { claimNoticeText, claimNotices } from './view'

const me = { keyHash: 'kh-me', address: 'addr_me' }
const canvases = [
  { id: 'aaaaaaaa11', datum: { state: 'open', creator: 'kh-me' } },
  { id: 'bbbbbbbb22', datum: { state: 'open', creator: 'kh-other' } },
  { id: 'cccccccc33', datum: { state: 'sold' } },
]
let n = 0
const req = (canvasId: string, claimant: string) => ({ utxo: { input: { txHash: `tx${n}`, outputIndex: n++ } }, datum: { canvasId, claimant } })

describe('claimNotices', () => {
  it('counts requests waiting on me as Creator, and my own requests elsewhere', () => {
    const n = claimNotices(
      canvases,
      [req('aaaaaaaa11', 'addr_x'), req('aaaaaaaa11', 'addr_y'), req('bbbbbbbb22', 'addr_me'), req('bbbbbbbb22', 'addr_z')],
      me.keyHash,
      me.address,
    )
    expect(n).toEqual([
      { canvasId: 'aaaaaaaa11', kind: 'approve', count: 2 },
      { canvasId: 'bbbbbbbb22', kind: 'mine', count: 1 },
    ])
  })

  it("flags my requests on sold or vanished (cancelled) Canvases as closed, and ignores others'", () => {
    expect(
      claimNotices(
        canvases,
        [req('cccccccc33', 'addr_me'), req('zzzzzzzz44', 'addr_me'), req('zzzzzzzz44', 'addr_me'), req('cccccccc33', 'addr_x')],
        me.keyHash,
        me.address,
      ),
    ).toEqual([
      { canvasId: 'cccccccc33', kind: 'closed', count: 1 },
      { canvasId: 'zzzzzzzz44', kind: 'closed', count: 2 },
    ])
  })

  it('lists approvals first, then closed, then my waiting requests; empty when nothing waits', () => {
    const kinds = claimNotices(
      canvases,
      [req('bbbbbbbb22', 'addr_me'), req('cccccccc33', 'addr_me'), req('aaaaaaaa11', 'addr_x')],
      me.keyHash,
      me.address,
    ).map((n) => n.kind)
    expect(kinds).toEqual(['approve', 'closed', 'mine'])
    expect(claimNotices(canvases, [], me.keyHash, me.address)).toEqual([])
  })

  it('drops declined requests from the Creator and tells the claimant', () => {
    const mine = req('aaaaaaaa11', 'addr_me')
    const declinedMine = req('bbbbbbbb22', 'addr_me')
    const declinedOther = req('aaaaaaaa11', 'addr_x')
    const refs = new Set([declinedMine, declinedOther].map((r) => `${r.utxo.input.txHash}#${r.utxo.input.outputIndex}`))
    // As Creator of aaaa: only the undeclined request counts. As claimant on bbbb: declined.
    expect(claimNotices(canvases, [mine, declinedMine, declinedOther], me.keyHash, me.address, refs)).toEqual([
      { canvasId: 'aaaaaaaa11', kind: 'approve', count: 1 },
      { canvasId: 'bbbbbbbb22', kind: 'declined', count: 1 },
    ])
  })

  it('words the banner', () => {
    expect(claimNoticeText({ canvasId: 'bbbbbbbb22', kind: 'declined', count: 1 })).toBe(
      'The Creator of Canvas bbbbbbbb declined your Claim request: withdraw your deposit',
    )
    expect(claimNoticeText({ canvasId: 'aaaaaaaa11', kind: 'approve', count: 2 })).toBe(
      '2 Claim requests waiting for your approval on Canvas aaaaaaaa',
    )
    expect(claimNoticeText({ canvasId: 'cccccccc33', kind: 'closed', count: 1 })).toBe(
      'Canvas cccccccc closed before your Claim was approved: withdraw your deposit in My Shares',
    )
    expect(claimNoticeText({ canvasId: 'bbbbbbbb22', kind: 'mine', count: 1 })).toBe(
      'Your 1 Claim request on Canvas bbbbbbbb is waiting for the Creator',
    )
  })
})
