// What the Canvas list and Open Canvas page show, as plain data: ownership as
// percentages first, raw Share counts second (DESIGN.md).

import {
  type OpenCanvasDatum,
  formatAmount,
  formatPercent,
  paymentAssetLabel,
  saleSplit,
  shareAllotment,
  totalShares,
} from 'colab-pot-off-chain'

export type ShareBarView = {
  /** Width percentages (0..100) of the three segments. */
  claimed: number
  next: number
  unclaimed: number
  claimedLabel: string
  nextLabel: string | null
}

/** Share bar for a Canvas: claimed / next Claim / unclaimed tail. */
export function shareBar(cap: number, claimsMade: number, sharesMinted: bigint): ShareBarView {
  const total = totalShares(cap)
  const nextShares = claimsMade < cap ? shareAllotment(cap, claimsMade) : 0n
  const pct = (n: bigint) => Number((n * 1_000_000n) / total) / 10_000
  const claimed = pct(sharesMinted)
  const next = pct(nextShares)
  return {
    claimed,
    next,
    unclaimed: Math.max(0, 100 - claimed - next),
    claimedLabel: formatPercent(sharesMinted, total),
    nextLabel: nextShares > 0n ? formatPercent(nextShares, total) : null,
  }
}

export type CanvasCardView = {
  price: string
  claims: string
  creatorShare: string
  bar: ShareBarView
}

export function canvasCard(d: OpenCanvasDatum, mainnet = false): CanvasCardView {
  return {
    price: `${formatAmount(d.askingPrice)} ${paymentAssetLabel(d.paymentAsset, mainnet)}`,
    claims: `${d.claimsMade} of ${d.cap} Claims`,
    creatorShare: formatPercent(shareAllotment(d.cap, 0), totalShares(d.cap)),
    bar: shareBar(d.cap, d.claimsMade, d.sharesMinted),
  }
}

/** The Open Canvas preview: what the Creator gets for a cap. */
export function openPreview(cap: number) {
  const total = totalShares(cap)
  const creator = shareAllotment(cap, 0)
  return {
    creatorPercent: formatPercent(creator, total),
    creatorShares: creator.toLocaleString('en-US'),
    totalShares: total.toLocaleString('en-US'),
    nextPercent: cap > 1 ? formatPercent(shareAllotment(cap, 1), total) : null,
    lastPercent: formatPercent(1n, total),
  }
}

/** What a Claim request would get if the Creator approved it next. */
export function claimPreview(d: OpenCanvasDatum, deposit: bigint, mainnet = false) {
  const total = totalShares(d.cap)
  const open = d.claimsMade < d.cap
  const shares = open ? shareAllotment(d.cap, d.claimsMade) : 0n
  return {
    open,
    percent: open ? formatPercent(shares, total) : null,
    shares: shares.toLocaleString('en-US'),
    claimNumber: d.claimsMade + 1,
    claimsLeft: d.cap - d.claimsMade,
    deposit: `${formatAmount(deposit)} ${mainnet ? 'ADA' : 'tADA'}`,
  }
}

/** The Buy panel: what the Buyer pays and where it goes (DESIGN.md: calm, exact). */
export function buyPreview(d: OpenCanvasDatum, feeBps: number, mainnet = false) {
  const unit = paymentAssetLabel(d.paymentAsset, mainnet)
  const money = (n: bigint) => `${formatAmount(n)} ${unit}`
  const { price, fee, vault } = saleSplit(d.askingPrice, feeBps)
  return {
    price: money(price),
    fee: money(fee),
    feePercent: formatPercent(BigInt(feeBps), 10_000n),
    vault: money(vault),
    claimsLeft: d.cap - d.claimsMade,
    claimedPercent: formatPercent(d.sharesMinted, totalShares(d.cap)),
  }
}
