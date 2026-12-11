import type { BrowserWallet } from '@meshsdk/core'
import {
  type Canvas,
  type ClaimRequestEntry,
  type Holding,
  formatAmount,
  holdingsIn,
  redeemErrors,
  redeemParts,
  shareUtxosOf,
  withdrawRequestParts,
} from 'colab-pot-off-chain'
import { useCallback, useEffect, useState } from 'react'
import { type Chain, CONFIRMING, CONFIRM_SLOW, waitForTx } from './chain'
import type { Protocol } from './OpenCanvas'
import { holdingView, redeemPreview } from './view'

type Props = {
  chain: Chain
  protocol: Protocol | null
  canvases: Canvas[] | null
  /** Every waiting Claim request; this wallet's stranded ones are listed for withdrawal. */
  claimRequests: ClaimRequestEntry[]
  wallet: BrowserWallet | null
  walletAddress: string | null
  onConnect: () => void
  onSelect: (id: string) => void
  /** Re-read the Canvases after a Redemption. */
  onChanged: () => void
}

type Status =
  | { kind: 'idle' }
  | { kind: 'working'; step: string }
  | { kind: 'done'; message: string }
  | { kind: 'error'; message: string }

/**
 * My Shares / Redeem: every Canvas whose Shares the connected wallet holds.
 * Open Canvases show the holder's percentage and its value at the Asking
 * price; Sold ones get a Redeem panel.
 */
export function MyShares({ chain, protocol, canvases, claimRequests, wallet, walletAddress, onConnect, onSelect, onChanged }: Props) {
  const mainnet = chain.network === 'mainnet'
  const [holdings, setHoldings] = useState<Holding[] | null>(null)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })

  const load = useCallback(async () => {
    if (!wallet || !canvases) return
    try {
      setHoldings(holdingsIn(canvases, await wallet.getUtxos()))
    } catch (e) {
      setStatus({ kind: 'error', message: `Could not read your Shares: ${e instanceof Error ? e.message : String(e)}` })
    }
  }, [wallet, canvases])
  useEffect(() => { void load() }, [load])

  if (!wallet)
    return (
      <section className="empty">
        <h1>My Shares</h1>
        <p>Connect a wallet to see your Shares.</p>
        <button className="btn btn-primary" onClick={onConnect}>Connect wallet</button>
      </section>
    )
  if (holdings === null)
    return (
      <section className="empty">
        <h1>My Shares</h1>
        <p className={status.kind === 'error' ? 'error' : undefined}>
          {status.kind === 'error' ? status.message : 'Loading your Shares…'}
        </p>
      </section>
    )

  async function redeem(canvas: Canvas, shares: bigint) {
    if (!wallet || !protocol) return
    try {
      setStatus({ kind: 'working', step: 'Building the Redemption…' })
      const utxos = await wallet.getUtxos()
      const parts = redeemParts({ script: protocol.script, canvas, shareUtxos: shareUtxosOf(utxos, canvas), shares })
      const built = await chain.builder.build(parts, { payer: wallet as never })
      setStatus({ kind: 'working', step: 'Waiting for your wallet to sign…' })
      const txHash = await wallet.submitTx(await wallet.signTx(built.tx, true))
      // Stay busy (buttons disabled) until the chain has it, then re-read.
      setStatus({ kind: 'working', step: CONFIRMING })
      if (!(await waitForTx(chain.provider, txHash))) {
        setStatus({ kind: 'error', message: `Transaction ${txHash.slice(0, 16)}… ${CONFIRM_SLOW}` })
        return
      }
      setStatus({ kind: 'done', message: `Redeemed. Your cut of the Vault is in your wallet. Transaction ${txHash.slice(0, 16)}…` })
      onChanged()
    } catch (e) {
      setStatus({ kind: 'error', message: e instanceof Error ? e.message : String(e) })
    }
  }

  async function withdraw(request: ClaimRequestEntry) {
    if (!wallet) return
    try {
      setStatus({ kind: 'working', step: 'Building the withdrawal…' })
      const built = await chain.builder.build(withdrawRequestParts({ request }), { payer: wallet as never })
      setStatus({ kind: 'working', step: 'Waiting for your wallet to sign…' })
      const txHash = await wallet.submitTx(await wallet.signTx(built.tx, true))
      setStatus({ kind: 'working', step: CONFIRMING })
      if (!(await waitForTx(chain.provider, txHash))) {
        setStatus({ kind: 'error', message: `Transaction ${txHash.slice(0, 16)}… ${CONFIRM_SLOW}` })
        return
      }
      setStatus({ kind: 'done', message: `Claim request withdrawn; your deposit is back. Transaction ${txHash.slice(0, 16)}…` })
      onChanged()
    } catch (e) {
      setStatus({ kind: 'error', message: e instanceof Error ? e.message : String(e) })
    }
  }

  // My requests whose Canvas was sold or cancelled: they can never be approved, only withdrawn.
  const openIds = new Set((canvases ?? []).filter((c) => c.datum.state === 'open').map((c) => c.id))
  const stranded = claimRequests.filter((r) => r.datum.claimant === walletAddress && !openIds.has(r.datum.canvasId))
  const sold = holdings.filter((h) => h.canvas.datum.state === 'sold')
  const open = holdings.filter((h) => h.canvas.datum.state === 'open')
  const busy = status.kind === 'working'

  return (
    <section className="my-shares" data-testid="my-shares">
      <h1>My Shares</h1>
      {stranded.length > 0 && (
        <>
          <h2>Closed Claim requests</h2>
          <p className="muted">These Canvases were sold or cancelled before your Claim was approved. Withdraw to get your deposit back.</p>
          <ul className="holding-list">
            {stranded.map((r) => (
              <li key={`${r.utxo.input.txHash}#${r.utxo.input.outputIndex}`} className="holding-row stranded-row" data-testid="stranded-request">
                <span>Canvas {r.datum.canvasId.slice(0, 8)}</span>
                <span className="muted">deposit {formatAmount(r.deposit)} {mainnet ? "ADA" : "tADA"}</span>
                <button className="btn btn-primary" disabled={busy} onClick={() => void withdraw(r)}>
                  Withdraw
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {holdings.length === 0 && stranded.length === 0 && <p className="muted">You don't hold any Shares yet.</p>}

      {sold.length > 0 && (
        <>
          <h2>Ready to redeem</h2>
          <p className="muted">These Canvases are sold. Return your Shares to take your cut of the Vault.</p>
          {sold.map((h) => (
            <RedeemPanel key={h.canvas.id} holding={h} mainnet={mainnet} busy={busy} onRedeem={(x) => void redeem(h.canvas, x)} />
          ))}
        </>
      )}

      {open.length > 0 && (
        <>
          <h2>Before a Sale</h2>
          <ul className="holding-list">
            {open.map((h) => {
              const v = holdingView(h, mainnet)
              return (
                <li key={h.canvas.id} className="holding-row" data-testid="holding-row">
                  <button className="card-link" onClick={() => onSelect(h.canvas.id)}>
                    <span>Canvas {h.canvas.id.slice(0, 8)}</span>
                    <strong>{v.percent}</strong>
                    <span className="muted">{v.shares} · worth {v.value} at the Asking price</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </>
      )}

      {status.kind === 'working' && <p className="muted" role="status">{status.step}</p>}
      {status.kind === 'done' && <p className="success" role="status">{status.message}</p>}
      {status.kind === 'error' && <p className="error" role="alert">{status.message}</p>}
    </section>
  )
}

/** Redeem panel: how many Shares to return and exactly what they pay. */
function RedeemPanel({ holding, mainnet, busy, onRedeem }: {
  holding: Holding
  mainnet: boolean
  busy: boolean
  onRedeem: (shares: bigint) => void
}) {
  const { canvas, shares: held } = holding
  const [text, setText] = useState(held.toString())
  if (canvas.datum.state !== 'sold') return null
  const x = /^\d+$/.test(text.trim()) ? BigInt(text.trim()) : 0n
  const p = redeemPreview(canvas.datum, x, mainnet)
  const error = redeemErrors(canvas, held, x)[0] ?? null
  const v = holdingView(holding, mainnet)

  return (
    <div className="redeem-panel" data-testid="redeem-panel">
      <div className="money-panel">
        <div className="money-row"><span>Canvas {canvas.id.slice(0, 8)}</span><strong>{v.percent} of the Vault</strong></div>
        <div className="money-row"><span>In the Vault</span><span>{p.vault} for {p.sharesLeft} Shares</span></div>
        <label className="money-row">
          <span>Shares to return (you hold {held.toLocaleString('en-US')})</span>
          <input className="input" inputMode="numeric" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <div className="money-row"><span>You receive</span><strong>{p.payout ?? '—'}</strong></div>
        <p className="muted">
          {p.last
            ? 'These are the last Shares: you receive everything left in the Vault.'
            : 'Your cut is rounded down; the last holder to redeem receives what rounding leaves.'}
        </p>
      </div>
      {error && <p className="error">{error}</p>}
      <button className="btn btn-primary btn-large" disabled={busy || error !== null} onClick={() => onRedeem(x)}>
        Redeem {p.payout ? `for ${p.payout}` : ''}
      </button>
    </div>
  )
}
