// What the Canvas list and Open Canvas page show, as plain data: ownership as
// percentages first, raw Share counts second (DESIGN.md).

import {
  type Holding,
  type OpenCanvasDatum,
  type SoldCanvasDatum,
  formatAmount,
  formatPercent,
  paymentAssetLabel,
  redemptionPayout,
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

/** One row of My Shares: ownership first, the raw Share count second. */
export type HoldingView =
  | { state: 'open'; percent: string; shares: string; value: string }
  | { state: 'sold'; percent: string; shares: string; value: string }

/**
 * A holding as My Shares shows it. Before a Sale: the percentage of the
 * claimed Shares and its value at the Asking price. After: the percentage of
 * the Shares still in the Vault and what redeeming them all pays.
 */
export function holdingView(h: Holding, mainnet = false): HoldingView {
  const d = h.canvas.datum
  const unit = paymentAssetLabel(d.paymentAsset, mainnet)
  const shares = `${h.shares.toLocaleString('en-US')} Share${h.shares === 1n ? '' : 's'}`
  if (d.state === 'open')
    return {
      state: 'open',
      percent: formatPercent(h.shares, d.sharesMinted),
      shares,
      value: `${formatAmount((d.askingPrice * h.shares) / d.sharesMinted)} ${unit}`,
    }
  const x = h.shares < d.sharesLeft ? h.shares : d.sharesLeft
  return {
    state: 'sold',
    percent: formatPercent(x, d.sharesLeft),
    shares,
    value: `${formatAmount(redemptionPayout(d.fundsLeft, d.sharesLeft, x))} ${unit}`,
  }
}

/** The Redeem panel for `x` Shares (DESIGN.md: calm, exact). */
export function redeemPreview(d: SoldCanvasDatum, x: bigint, mainnet = false) {
  const unit = paymentAssetLabel(d.paymentAsset, mainnet)
  const valid = x > 0n && x <= d.sharesLeft
  return {
    vault: `${formatAmount(d.fundsLeft)} ${unit}`,
    sharesLeft: d.sharesLeft.toLocaleString('en-US'),
    percent: valid ? formatPercent(x, d.sharesLeft) : null,
    payout: valid ? `${formatAmount(redemptionPayout(d.fundsLeft, d.sharesLeft, x))} ${unit}` : null,
    last: x === d.sharesLeft,
  }
}

export type ClaimNotice = {
  canvasId: string
  /**
   * approve: Claim requests waiting on this wallet as Creator. mine: this
   * wallet's own requests waiting on a Creator. closed: this wallet's own
   * requests on a Canvas that was sold or cancelled, which can only be
   * withdrawn now (the deposit comes back). declined: this wallet's own
   * requests its Creator declined; withdrawing returns the deposit.
   */
  kind: 'approve' | 'declined' | 'closed' | 'mine'
  count: number
}

const NOTICE_ORDER: Record<ClaimNotice['kind'], number> = { approve: 0, declined: 1, closed: 2, mine: 3 }

/**
 * What a connected wallet should hear about: Claim requests waiting for its
 * approval (on Open Canvases it created), its own requests still waiting, and
 * its own requests stranded on a sold or cancelled (no longer listed) Canvas.
 * Requests in `declined` (refs `txHash#index`) leave the Creator's list and
 * tell the claimant to withdraw.
 */
export function claimNotices(
  canvases: readonly { id: string; datum: { state: string; creator?: string } }[],
  requests: readonly { utxo: { input: { txHash: string; outputIndex: number } }; datum: { canvasId: string; claimant: string } }[],
  keyHash: string,
  address: string,
  declined: ReadonlySet<string> = new Set(),
): ClaimNotice[] {
  const byId = new Map(canvases.map((c) => [c.id, c]))
  const counts = new Map<string, ClaimNotice>()
  const bump = (canvasId: string, kind: ClaimNotice['kind']) => {
    const k = `${kind}:${canvasId}`
    const n = counts.get(k) ?? { canvasId, kind, count: 0 }
    n.count += 1
    counts.set(k, n)
  }
  for (const r of requests) {
    const c = byId.get(r.datum.canvasId)
    if (!c || c.datum.state !== 'open') {
      if (r.datum.claimant === address) bump(r.datum.canvasId, 'closed')
    } else if (declined.has(`${r.utxo.input.txHash}#${r.utxo.input.outputIndex}`)) {
      if (r.datum.claimant === address) bump(c.id, 'declined')
    } else if (c.datum.creator === keyHash) bump(c.id, 'approve')
    else if (r.datum.claimant === address) bump(c.id, 'mine')
  }
  return [...counts.values()].sort((a, b) => NOTICE_ORDER[a.kind] - NOTICE_ORDER[b.kind])
}

/** Banner text for one notice. */
export function claimNoticeText(n: ClaimNotice): string {
  const s = n.count === 1 ? '' : 's'
  const canvas = `Canvas ${n.canvasId.slice(0, 8)}`
  if (n.kind === 'approve') return `${n.count} Claim request${s} waiting for your approval on ${canvas}`
  if (n.kind === 'declined')
    return `The Creator of ${canvas} declined your Claim request${s}: withdraw your deposit${s}`
  if (n.kind === 'closed')
    return `${canvas} closed before your Claim was approved: withdraw your deposit${s} in My Shares`
  return `Your ${n.count} Claim request${s} on ${canvas} ${n.count === 1 ? 'is' : 'are'} waiting for the Creator`
}
