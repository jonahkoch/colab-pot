import { describe, expect, it } from 'vitest'
import { claimNoticeText, claimNotices } from './view'

const me = { keyHash: 'kh-me', address: 'addr_me' }
const canvases = [
  { id: 'aaaaaaaa11', datum: { state: 'open', creator: 'kh-me' } },
  { id: 'bbbbbbbb22', datum: { state: 'open', creator: 'kh-other' } },
  { id: 'cccccccc33', datum: { state: 'sold' } },
]
const req = (canvasId: string, claimant: string) => ({ datum: { canvasId, claimant } })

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

  it('ignores sold and unknown Canvases, and is empty when nothing waits', () => {
    expect(claimNotices(canvases, [req('cccccccc33', 'addr_me'), req('zzzz', 'addr_me')], me.keyHash, me.address)).toEqual([])
    expect(claimNotices(canvases, [], me.keyHash, me.address)).toEqual([])
  })

  it('words the banner', () => {
    expect(claimNoticeText({ canvasId: 'aaaaaaaa11', kind: 'approve', count: 2 })).toBe(
      '2 Claim requests waiting for your approval on Canvas aaaaaaaa',
    )
    expect(claimNoticeText({ canvasId: 'bbbbbbbb22', kind: 'mine', count: 1 })).toBe(
      'Your 1 Claim request on Canvas bbbbbbbb is waiting for the Creator',
    )
  })
})
