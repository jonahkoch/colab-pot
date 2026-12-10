import { describe, expect, it } from 'vitest'
import { ADA } from 'colab-pot-off-chain'
import { buyPreview, canvasCard, claimPreview, openPreview, shareBar } from './view'

describe('shareBar', () => {
  it('splits a new Canvas into claimed, next Claim and unclaimed tail', () => {
    const bar = shareBar(4, 1, 8n)
    expect(bar).toMatchObject({ claimed: 50, next: 25, unclaimed: 25 })
    expect(bar.claimedLabel).toBe('50%')
    expect(bar.nextLabel).toBe('25%')
  })
  it('has no next Claim at the cap', () => {
    expect(shareBar(1, 1, 1n).nextLabel).toBeNull()
  })
})

describe('canvasCard', () => {
  it('shows the price, Claims and the Creator percentage', () => {
    const card = canvasCard({
      state: 'open', creator: '11'.repeat(28), seedImage: 'bafy', paymentAsset: ADA,
      askingPrice: 12_500_000n, cap: 30, claimsMade: 1, sharesMinted: 1n << 29n,
    })
    expect(card).toMatchObject({ price: '12.5 tADA', claims: '1 of 30 Claims', creatorShare: '50%' })
  })
})

describe('openPreview', () => {
  it('describes what the Creator receives', () => {
    expect(openPreview(30)).toMatchObject({
      creatorPercent: '50%', creatorShares: '536,870,912', totalShares: '1,073,741,824',
      nextPercent: '25%', lastPercent: '0.000000093%',
    })
    expect(openPreview(1).nextPercent).toBeNull()
  })
})

describe('claimPreview', () => {
  const d = {
    state: 'open' as const, creator: '11'.repeat(28), seedImage: 'bafy', paymentAsset: ADA,
    askingPrice: 1n, cap: 4, claimsMade: 1, sharesMinted: 8n,
  }
  it('shows the next Halving allotment and the deposit', () => {
    expect(claimPreview(d, 2_000_000n)).toMatchObject({
      open: true, percent: '25%', shares: '4', claimNumber: 2, claimsLeft: 3, deposit: '2 tADA',
    })
  })
  it('is closed at the cap', () => {
    expect(claimPreview({ ...d, claimsMade: 4, sharesMinted: 15n }, 2_000_000n)).toMatchObject({ open: false, percent: null })
  })
})

describe('buyPreview', () => {
  it('shows the Asking price, the 1% fee and what goes to the Vault', () => {
    const p = buyPreview({
      state: 'open', creator: '', seedImage: 'cid', paymentAsset: ADA,
      askingPrice: 300_000_000n, cap: 4, claimsMade: 2, sharesMinted: 12n,
    }, 100)
    expect(p).toEqual({
      price: '300 tADA', fee: '3 tADA', feePercent: '1%', vault: '297 tADA',
      claimsLeft: 2, claimedPercent: '75%',
    })
  })
})
