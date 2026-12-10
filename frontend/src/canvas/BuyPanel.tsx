import { type BrowserWallet } from '@meshsdk/core'
import { type Canvas, buyErrors, buyParts } from 'colab-pot-off-chain'
import type { Protocol } from './OpenCanvas'
import { buyPreview } from './view'

type Props = {
  canvas: Canvas
  protocol: Protocol
  mainnet: boolean
  busy: boolean
  wallet: BrowserWallet | null
  walletAddress: string | null
  /** The connected wallet is the Creator's: the same action is a Buyout. */
  isCreator: boolean
  onConnect: () => void
  onBuy: (parts: ReturnType<typeof buyParts>, done: string) => Promise<void>
}

/** Buy panel (Buyout for the Creator): plain numbers, one button. */
export function BuyPanel({ canvas, protocol, mainnet, busy, wallet, walletAddress, isCreator, onConnect, onBuy }: Props) {
  if (canvas.datum.state !== 'open') return null
  const p = buyPreview(canvas.datum, protocol.settings.feeBps, mainnet)
  const error = buyErrors(canvas)[0] ?? null
  const action = isCreator ? 'Buy out' : 'Buy'

  function buy() {
    if (!walletAddress || error) return
    const what = isCreator
      ? `Buy out your Canvas for ${p.price}? Claims close and Share holders redeem their cut of ${p.vault} from the Vault.`
      : `Buy this Canvas for ${p.price}? You receive the Canvas NFT in the same transaction.`
    if (!window.confirm(what)) return
    void onBuy(
      buyParts({
        script: protocol.script,
        canvas,
        settingsUtxo: protocol.utxo,
        protocol: protocol.settings,
        buyerAddress: walletAddress,
      }),
      isCreator ? 'Buyout done. The Canvas NFT is in your wallet.' : 'Canvas bought. The Canvas NFT is in your wallet.',
    )
  }

  return (
    <div className="buy-panel" data-testid="buy-panel">
      <div className="money-panel">
        <div className="money-row"><span>Asking price</span><strong>{p.price}</strong></div>
        <div className="money-row"><span>Protocol fee ({p.feePercent})</span><span>{p.fee}</span></div>
        <div className="money-row"><span>To the Vault, for Share holders</span><strong>{p.vault}</strong></div>
        <p className="muted">
          You receive the Canvas NFT in the same transaction. Claims close at the Sale: {p.claimedPercent} of
          Shares are claimed{p.claimsLeft > 0 ? `, ${p.claimsLeft} Claims will never be made` : ''}.
        </p>
      </div>
      {error && <p className="error">{error}</p>}
      {wallet ? (
        <button className="btn btn-primary btn-large" disabled={busy || error !== null} onClick={buy}>
          {action} for {p.price}
        </button>
      ) : (
        <button className="btn btn-primary btn-large" onClick={onConnect}>Connect wallet to buy</button>
      )}
    </div>
  )
}
