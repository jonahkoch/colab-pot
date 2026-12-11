import { type BrowserWallet, type PlutusScript } from '@meshsdk/core'
import {
  type Canvas,
  cancelErrors,
  cancelParts,
  formatAmount,
  parseAmount,
  raisePriceErrors,
  raisePriceParts,
  sharesIn,
} from 'colab-pot-off-chain'
import { useEffect, useState } from 'react'
import { type Chain, CONFIRMING, CONFIRM_SLOW, waitForTx } from './chain'

type Props = {
  canvas: Canvas
  chain: Chain
  script: PlutusScript
  wallet: BrowserWallet
  /** Called after a transaction is submitted. */
  onChanged: (txHash: string) => void
}

type Status =
  | { kind: 'idle' }
  | { kind: 'working'; step: string }
  | { kind: 'done'; message: string }
  | { kind: 'error'; message: string }

/** Raise price and Cancel, shown to the Creator only (on an Open Canvas). */
export function CreatorControls({ canvas, chain, script, wallet, onChanged }: Props) {
  const [priceText, setPriceText] = useState('')
  const [sharesHeld, setSharesHeld] = useState<bigint | null>(null)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })

  useEffect(() => {
    let live = true
    void wallet.getUtxos().then((utxos) => { if (live) setSharesHeld(sharesIn(utxos, canvas.shareUnit)) })
    return () => { live = false }
  }, [wallet, canvas.shareUnit, status.kind])

  if (canvas.datum.state !== 'open') return null
  const current = canvas.datum.askingPrice

  let newPrice: bigint | null = null
  let priceError: string | null = null
  if (priceText.trim() !== '') {
    try {
      newPrice = parseAmount(priceText)
      priceError = raisePriceErrors(canvas, newPrice)[0] ?? null
    } catch (e) {
      priceError = (e as Error).message
    }
  }
  const cancelError = sharesHeld === null ? 'Counting your Shares…' : cancelErrors(canvas, sharesHeld)[0] ?? null
  const busy = status.kind === 'working'

  async function run(parts: Parameters<Chain['builder']['build']>[0], done: string) {
    try {
      setStatus({ kind: 'working', step: 'Building the transaction…' })
      const built = await chain.builder.build(parts, { payer: wallet as never })
      setStatus({ kind: 'working', step: 'Waiting for your wallet to sign…' })
      const txHash = await wallet.signTx(built.tx, true).then((signed) => wallet.submitTx(signed))
      // Stay busy (buttons disabled) until the chain has it, then re-read.
      setStatus({ kind: 'working', step: CONFIRMING })
      if (!(await waitForTx(chain.provider, txHash))) {
        setStatus({ kind: 'error', message: `Transaction ${txHash.slice(0, 16)}… ${CONFIRM_SLOW}` })
        return
      }
      setStatus({ kind: 'done', message: done })
      onChanged(txHash)
    } catch (e) {
      setStatus({ kind: 'error', message: e instanceof Error ? e.message : String(e) })
    }
  }

  async function raise() {
    if (newPrice === null || priceError) return
    await run(raisePriceParts({ script, canvas, newPrice }), `Asking price raised to ${formatAmount(newPrice)}.`)
  }

  async function cancel() {
    if (cancelError) return
    if (!window.confirm('Cancel this Canvas? Its Canvas NFT and every Share are burned. This cannot be undone.')) return
    const shareUtxos = (await wallet.getUtxos()).filter((u) =>
      u.output.amount.some((a) => a.unit === canvas.shareUnit),
    )
    await run(cancelParts({ script, canvas, shareUtxos }), 'Canvas cancelled.')
  }

  return (
    <details className="creator-controls" data-testid="creator-controls">
      <summary>Creator</summary>
      <div className="price-row">
        <input
          className="input"
          inputMode="decimal"
          placeholder={formatAmount(current)}
          aria-label="New Asking price"
          value={priceText}
          onChange={(e) => setPriceText(e.target.value)}
        />
        <button className="btn" disabled={busy || newPrice === null || priceError !== null} onClick={raise}>
          Raise price
        </button>
      </div>
      {priceError && <p className="error">{priceError}</p>}
      <button className="btn" disabled={busy || cancelError !== null} onClick={cancel}>
        Cancel Canvas
      </button>
      {cancelError && sharesHeld !== null && <p className="muted">{cancelError}</p>}
      {status.kind === 'working' && <p className="muted" role="status">{status.step}</p>}
      {status.kind === 'done' && <p className="success" role="status">{status.message}</p>}
      {status.kind === 'error' && <p className="error" role="alert">{status.message}</p>}
    </details>
  )
}
