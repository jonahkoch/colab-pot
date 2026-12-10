import { describe, expect, it } from 'vitest'
import { ADA } from 'colab-pot-off-chain'
import type { Canvas } from 'colab-pot-off-chain'
import { buyPreview, canvasCard, claimPreview, holdingView, openPreview, redeemPreview, shareBar } from './view'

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

describe('holdingView', () => {
  const base = { id: 'ab', policyId: 'cd', nftUnit: 'n', stateUnit: 's', shareUnit: 'sh', stateUtxo: {} as never, holdsNft: true }
  it('shows an Open Canvas holding as a share of the claimed Shares at the Asking price', () => {
    const canvas: Canvas = {
      ...base,
      datum: {
        state: 'open', creator: '', seedImage: 'cid', paymentAsset: ADA,
        askingPrice: 300_000_000n, cap: 4, claimsMade: 2, sharesMinted: 12n,
      },
    }
    expect(holdingView({ canvas, shares: 4n })).toEqual({
      state: 'open', percent: '33.33%', shares: '4 Shares', value: '100 tADA',
    })
  })
  it('shows a Sold Canvas holding as its cut of the Vault', () => {
    const canvas: Canvas = {
      ...base, holdsNft: false,
      datum: { state: 'sold', paymentAsset: ADA, fundsLeft: 297_000_000n, sharesLeft: 12n },
    }
    expect(holdingView({ canvas, shares: 1n })).toEqual({
      state: 'sold', percent: '8.33%', shares: '1 Share', value: '24.75 tADA',
    })
  })
})

describe('redeemPreview', () => {
  const d = { state: 'sold' as const, paymentAsset: ADA, fundsLeft: 100n, sharesLeft: 3n }
  it('rounds the payout down', () => {
    expect(redeemPreview(d, 1n)).toEqual({
      vault: '0.0001 tADA', sharesLeft: '3', percent: '33.33%', payout: '0.000033 tADA', last: false,
    })
  })
  it('gives the last holder everything', () => {
    expect(redeemPreview(d, 3n)).toMatchObject({ payout: '0.0001 tADA', last: true })
  })
  it('has no payout outside 1..sharesLeft', () => {
    expect(redeemPreview(d, 4n).payout).toBeNull()
    expect(redeemPreview(d, 0n).payout).toBeNull()
  })
})
