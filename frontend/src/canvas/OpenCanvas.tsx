import { type BrowserWallet, type PlutusScript, type UTxO, deserializeAddress } from '@meshsdk/core'
import {
  OPEN_CAP,
  type ProtocolSettings,
  newCanvasDatum,
  openCanvasErrors,
  openCanvasParts,
  parseAmount,
  paymentAssetLabel,
  pickSeed,
  pinFile,
} from 'colab-pot-off-chain'
import { useEffect, useMemo, useState } from 'react'
import { type Chain, CONFIRMING, CONFIRM_SLOW, pinningEndpoint, waitForTx } from './chain'
import { openPreview } from './view'

export type Protocol = { utxo: UTxO; settings: ProtocolSettings; script: PlutusScript }

type Props = {
  chain: Chain
  protocol: Protocol
  wallet: BrowserWallet | null
  onConnect: () => void
  onOpened: (txHash: string) => void
}

type Status =
  | { kind: 'idle' }
  | { kind: 'working'; step: string }
  | { kind: 'done'; txHash: string }
  | { kind: 'error'; message: string }

/** Open Canvas: seed image, Contributor cap, Asking price, then open. */
export function OpenCanvas({ chain, protocol, wallet, onConnect, onOpened }: Props) {
  const { settings } = protocol
  const [file, setFile] = useState<File | null>(null)
  const [capOpen, setCapOpen] = useState(true)
  const [capText, setCapText] = useState('8')
  const [priceText, setPriceText] = useState('')
  const [assetIx, setAssetIx] = useState(0)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })

  const previewUrl = useMemo(() => (file ? URL.createObjectURL(file) : null), [file])
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl) }, [previewUrl])

  const maxCap = Math.min(settings.maxCap, OPEN_CAP)
  const cap = capOpen ? maxCap : Number(capText)
  const paymentAsset = settings.allowedPaymentAssets[assetIx] ?? settings.allowedPaymentAssets[0]
  let askingPrice = 0n
  let priceError: string | null = null
  if (priceText.trim() !== '') {
    try { askingPrice = parseAmount(priceText) } catch (e) { priceError = (e as Error).message }
  }
  const errors = [
    ...openCanvasErrors({ seedImage: file ? 'pending' : '', paymentAsset, askingPrice, cap }, settings),
    ...(priceError ? [priceError] : []),
  ]
  const capValid = Number.isInteger(cap) && cap >= 1 && cap <= settings.maxCap
  const preview = capValid ? openPreview(cap) : null
  const busy = status.kind === 'working'

  async function open() {
    if (!wallet || !file || errors.length > 0) return
    try {
      setStatus({ kind: 'working', step: 'Uploading the seed image to IPFS…' })
      const seedImage = await pinFile(file, pinningEndpoint(), fetch, file.name)
      setStatus({ kind: 'working', step: 'Building the transaction…' })
      const creatorAddress = await wallet.getChangeAddress()
      const creator = deserializeAddress(creatorAddress).pubKeyHash
      const parts = openCanvasParts({
        script: protocol.script,
        settingsUtxo: protocol.utxo,
        seedUtxo: pickSeed(await wallet.getUtxos()),
        creator,
        creatorAddress,
        datum: newCanvasDatum({ seedImage, paymentAsset, askingPrice, cap }, creator),
        networkId: chain.networkId,
      })
      const built = await chain.builder.build(parts, { payer: wallet as never })
      setStatus({ kind: 'working', step: 'Waiting for your wallet to sign…' })
      const signed = await wallet.signTx(built.tx, true)
      const txHash = await wallet.submitTx(signed)
      // Stay busy (button disabled) until the chain has it, then show the list.
      setStatus({ kind: 'working', step: CONFIRMING })
      if (!(await waitForTx(chain.provider, txHash))) {
        setStatus({ kind: 'error', message: `Transaction ${txHash.slice(0, 16)}… ${CONFIRM_SLOW}` })
        return
      }
      setStatus({ kind: 'done', txHash })
      onOpened(txHash)
    } catch (e) {
      setStatus({ kind: 'error', message: e instanceof Error ? e.message : String(e) })
    }
  }

  return (
    <section className="open-canvas">
      <h1>Open Canvas</h1>
      <div className="open-grid">
        <label className={`dropzone${previewUrl ? ' has-image' : ''}`}>
          {previewUrl ? <img src={previewUrl} alt="Seed image preview" /> : <span>Drop your seed image here, or click to choose one</span>}
          <input type="file" accept="image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>

        <div className="open-form">
          <fieldset>
            <legend>Contributor cap</legend>
            <label className="choice">
              <input type="radio" checked={capOpen} onChange={() => setCapOpen(true)} />
              Leave it open ({maxCap} Claims)
            </label>
            <label className="choice">
              <input type="radio" checked={!capOpen} onChange={() => setCapOpen(false)} />
              Up to
              <input
                className="input input-narrow"
                type="number"
                min={1}
                max={settings.maxCap}
                value={capText}
                disabled={capOpen}
                onChange={(e) => setCapText(e.target.value)}
              />
              Claims
            </label>
          </fieldset>

          <fieldset>
            <legend>Asking price</legend>
            <div className="price-row">
              <input
                className="input"
                inputMode="decimal"
                placeholder="100"
                value={priceText}
                onChange={(e) => setPriceText(e.target.value)}
              />
              <select className="input" value={assetIx} onChange={(e) => setAssetIx(Number(e.target.value))}>
                {settings.allowedPaymentAssets.map((a, i) => (
                  <option key={`${a.policyId}.${a.assetName}`} value={i}>
                    {paymentAssetLabel(a, chain.network === 'mainnet')}
                  </option>
                ))}
              </select>
            </div>
            <p className="muted">You can raise it later, never lower it.</p>
          </fieldset>

          {preview && (
            <div className="money-panel" data-testid="open-preview">
              <div className="money-row"><span>You receive (first Claim)</span><strong>{preview.creatorPercent}</strong></div>
              {preview.nextPercent && <div className="money-row"><span>Next Claim</span><strong>{preview.nextPercent}</strong></div>}
              <div className="money-row"><span>Last Claim</span><strong>{preview.lastPercent}</strong></div>
              <p className="muted">{preview.creatorShares} of {preview.totalShares} Shares</p>
            </div>
          )}

          {errors.filter((e) => e !== 'Upload a seed image first').map((e) => <p key={e} className="error">{e}</p>)}

          {wallet ? (
            <button className="btn btn-primary btn-large" disabled={busy || errors.length > 0} onClick={open}>
              {busy ? status.step : 'Open Canvas'}
            </button>
          ) : (
            <button className="btn btn-primary btn-large" onClick={onConnect}>Connect wallet to open</button>
          )}
          {status.kind === 'done' && <p className="success" role="status">Canvas opened. Transaction {status.txHash.slice(0, 16)}…</p>}
          {status.kind === 'error' && <p className="error" role="alert">{status.message}</p>}
        </div>
      </div>
    </section>
  )
}
