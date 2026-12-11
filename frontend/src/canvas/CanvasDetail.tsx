import { type BrowserWallet, deserializeAddress } from '@meshsdk/core'
import {
  type Canvas,
  type ClaimRecord,
  type ClaimRequestEntry,
  claimErrors,
  claimParts,
  declineParts,
  formatAmount,
  getClaimHistory,
  paymentAssetLabel,
  listClaimRequests,
  pinFile,
  remixTree,
  requestRef,
  requestClaimErrors,
  requestClaimParts,
  withdrawRequestParts,
} from 'colab-pot-off-chain'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { shortAddress } from '../wallet/network'
import { type Chain, CONFIRMING, CONFIRM_SLOW, imageUrl, pinningEndpoint, waitForTx } from './chain'
import type { Protocol } from './OpenCanvas'
import { BuyPanel } from './BuyPanel'
import { ClaimHistory } from './ClaimHistory'
import { RemixTree } from './RemixTree'
import { ShareBar } from './ShareBar'
import { canvasCard, claimPreview } from './view'

type Props = {
  chain: Chain
  protocol: Protocol
  canvas: Canvas
  wallet: BrowserWallet | null
  walletAddress: string | null
  onConnect: () => void
  /** Re-read the Canvas after a transaction. */
  onChanged: () => void
  /** Open the drawer on this tab (the Creator's notice opens Approvals). */
  initialTab?: Tab
  /** Refs (`txHash#index`) of requests their Creator declined, read from the chain. */
  declined: ReadonlySet<string>
}

type Status =
  | { kind: 'idle' }
  | { kind: 'working'; step: string }
  | { kind: 'done'; message: string }
  | { kind: 'error'; message: string }

type Tab = 'request' | 'approvals' | 'buy'

/** Canvas detail: image, Share bar, remix tree, and the bottom drawer (Request Claim, approvals, Buy). */
export function CanvasDetail({ chain, protocol, canvas, wallet, walletAddress, onConnect, onChanged, initialTab, declined }: Props) {
  const mainnet = chain.network === 'mainnet'
  const [requests, setRequests] = useState<ClaimRequestEntry[]>([])
  const [history, setHistory] = useState<ClaimRecord[]>([])
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const [tab, setTab] = useState<Tab>(initialTab ?? 'request')

  const load = useCallback(async () => {
    try {
      const [r, h] = await Promise.all([
        listClaimRequests(chain.provider, chain.networkId, canvas),
        getClaimHistory(chain.provider as never, canvas, chain.networkId),
      ])
      setRequests(r)
      setHistory(h)
    } catch (e) {
      setStatus({ kind: 'error', message: `Could not read Claim requests: ${e instanceof Error ? e.message : String(e)}` })
    }
  }, [chain, canvas])
  useEffect(() => { void load() }, [load])

  const d = canvas.datum
  const tree = useMemo(
    () => remixTree(d.state === 'open' ? d.seedImage : '', history, requests.map((r) => r.datum)),
    [d, history, requests],
  )
  if (d.state !== 'open')
    return (
      <section className="empty">
        <h1>Canvas {canvas.id.slice(0, 8)}</h1>
        <p>This Canvas is sold. Claims are closed, and Share holders redeem their cut from My Shares.</p>
        <p className="muted">
          Vault: {formatAmount(d.fundsLeft)} {paymentAssetLabel(d.paymentAsset, mainnet)} for {d.sharesLeft.toLocaleString('en-US')} Shares
        </p>
        <h2>Claim history</h2>
        <ClaimHistory history={history} cap={null} />
      </section>
    )

  const card = canvasCard(d, mainnet)
  const keyHash = walletAddress ? deserializeAddress(walletAddress).pubKeyHash : null
  const isCreator = keyHash === d.creator
  const mine = requests.filter((r) => r.datum.claimant === walletAddress)
  const pending = requests.filter((r) => !declined.has(requestRef(r)))
  const declinedHere = requests.filter((r) => declined.has(requestRef(r)))
  const busy = status.kind === 'working'

  const approve = (r: ClaimRequestEntry) =>
    void run('Building the Claim…', async () => claimParts({
      script: protocol.script, settingsUtxo: protocol.utxo, canvas, request: r,
    }), 'Claim approved.')

  async function run(step: string, build: () => Promise<Parameters<Chain['builder']['build']>[0]>, done: string) {
    if (!wallet) return
    try {
      setStatus({ kind: 'working', step })
      const built = await chain.builder.build(await build(), { payer: wallet as never })
      setStatus({ kind: 'working', step: 'Waiting for your wallet to sign…' })
      const txHash = await wallet.submitTx(await wallet.signTx(built.tx, true))
      // Stay busy (buttons disabled) until the chain has it, then re-read.
      setStatus({ kind: 'working', step: CONFIRMING })
      if (!(await waitForTx(chain.provider, txHash))) {
        setStatus({ kind: 'error', message: `Transaction ${txHash.slice(0, 16)}… ${CONFIRM_SLOW}` })
        return
      }
      await load()
      onChanged()
      setStatus({ kind: 'done', message: `${done} Transaction ${txHash.slice(0, 16)}…` })
    } catch (e) {
      setStatus({ kind: 'error', message: e instanceof Error ? e.message : String(e) })
    }
  }

  return (
    <section className="canvas-detail">
      <div className="detail-grid">
        <div className="canvas-image detail-image">
          <img src={imageUrl(d.seedImage)} alt="Seed image" />
          <span className="price-tag">{card.price}</span>
        </div>
        <div className="detail-side">
          <h1>Canvas {canvas.id.slice(0, 8)}</h1>
          <p className="muted">{card.claims} · Creator {shortAddress(d.creator, 6, 4)}{isCreator ? ' (you)' : ''}</p>
          <ShareBar bar={card.bar} />
          <h2>Remix tree</h2>
          <RemixTree tree={tree} />
          <h2>Claim history</h2>
          <ClaimHistory history={history} cap={d.cap} />
        </div>
      </div>

      <aside className="drawer-bottom" aria-label="Canvas actions">
        <div className="drawer-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'request'} className="tab" onClick={() => setTab('request')}>Request Claim</button>
          <button role="tab" aria-selected={tab === 'buy'} className="tab" onClick={() => setTab('buy')}>
            {isCreator ? 'Buyout' : 'Buy'}
          </button>
          {isCreator && (
            <button role="tab" aria-selected={tab === 'approvals'} className="tab" onClick={() => setTab('approvals')}>
              Approvals{pending.length > 0 ? ` (${pending.length})` : ''}
            </button>
          )}
        </div>

        {tab === 'buy' ? (
          <BuyPanel
            canvas={canvas}
            protocol={protocol}
            mainnet={mainnet}
            busy={busy}
            wallet={wallet}
            walletAddress={walletAddress}
            isCreator={isCreator}
            onConnect={onConnect}
            onBuy={(parts, done) => run('Building the Buy…', async () => parts, done)}
          />
        ) : tab === 'request' || !isCreator ? (
          <RequestClaim
            canvas={canvas}
            protocol={protocol}
            tree={tree}
            mainnet={mainnet}
            busy={busy}
            wallet={wallet}
            onConnect={onConnect}
            onRequest={(contribution, parent) =>
              run('Building the Claim request…', async () => requestClaimParts({
                canvas,
                settings: protocol.settings,
                contribution,
                parent,
                claimant: walletAddress!,
                networkId: chain.networkId,
              }), 'Claim requested. The Creator can now approve it.')}
          />
        ) : (
          <div className="request-cards" data-testid="approvals">
            {pending.length === 0 && <p className="muted">No Claim requests are waiting.</p>}
            {pending.map((r) => {
              const errs = claimErrors(canvas, r, protocol.settings)
              return (
                <RequestCard key={requestRef(r)} request={r}>
                  {errs.map((e) => <p key={e} className="error">{e}</p>)}
                  <div className="request-actions">
                    <button className="btn btn-primary" disabled={busy || errs.length > 0} onClick={() => approve(r)}>
                      Approve Claim
                    </button>
                    <button
                      className="btn"
                      disabled={busy}
                      title="Records your decline on chain (a small fee). The deposit stays the contributor's to withdraw."
                      onClick={() => run('Building the decline…', async () => declineParts({
                        canvas, creatorKeyHash: d.creator, requests: [r],
                      }), 'Declined. The contributor will see it and can withdraw their deposit.')}
                    >
                      Decline
                    </button>
                  </div>
                </RequestCard>
              )
            })}
            {declinedHere.length > 0 && (
              <details className="declined-list">
                <summary>Declined ({declinedHere.length})</summary>
                <p className="muted">Waiting for the contributor to withdraw. You can still approve one if you change your mind.</p>
                {declinedHere.map((r) => {
                  const errs = claimErrors(canvas, r, protocol.settings)
                  return (
                    <RequestCard key={requestRef(r)} request={r}>
                      <button className="btn" disabled={busy || errs.length > 0} onClick={() => approve(r)}>
                        Approve anyway
                      </button>
                    </RequestCard>
                  )
                })}
              </details>
            )}
          </div>
        )}

        {mine.length > 0 && (
          <>
            <h3>Your Claim requests</h3>
            <div className="request-cards">
              {mine.map((r) => (
                <RequestCard key={requestRef(r)} request={r}>
                  {declined.has(requestRef(r)) && (
                    <p className="error">The Creator declined this request. Withdraw it to get your deposit back.</p>
                  )}
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() => run('Building the withdrawal…', async () => withdrawRequestParts({ request: r }), 'Claim request withdrawn; your deposit is back.')}
                  >
                    Withdraw
                  </button>
                </RequestCard>
              ))}
            </div>
          </>
        )}

        {status.kind === 'working' && <p className="muted" role="status">{status.step}</p>}
        {status.kind === 'done' && <p className="success" role="status">{status.message}</p>}
        {status.kind === 'error' && <p className="error" role="alert">{status.message}</p>}
      </aside>
    </section>
  )
}

function RequestCard({ request, children }: { request: ClaimRequestEntry; children: React.ReactNode }) {
  return (
    <div className="request-card" data-testid="request-card">
      <img src={imageUrl(request.datum.contribution)} alt="Contribution" loading="lazy" />
      <div className="request-body">
        <p className="muted">Remix of <img className="thumb" src={imageUrl(request.datum.parent)} alt="Parent image" /></p>
        <p className="muted">Contributor {shortAddress(request.datum.claimant, 10, 4)}</p>
        {children}
      </div>
    </div>
  )
}

type RequestProps = {
  canvas: Canvas
  protocol: Protocol
  tree: ReturnType<typeof remixTree>
  mainnet: boolean
  busy: boolean
  wallet: BrowserWallet | null
  onConnect: () => void
  onRequest: (contribution: string, parent: string) => Promise<void>
}

/** Request Claim: pick the image to remix, upload the Contribution, see the Claim, post the request. */
function RequestClaim({ canvas, protocol, tree, mainnet, busy, wallet, onConnect, onRequest }: RequestProps) {
  const [parent, setParent] = useState<string | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [pinError, setPinError] = useState<string | null>(null)
  const previewUrl = useMemo(() => (file ? URL.createObjectURL(file) : null), [file])
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl) }, [previewUrl])
  if (canvas.datum.state !== 'open') return null
  const preview = claimPreview(canvas.datum, protocol.settings.claimRequestDeposit, mainnet)
  const errors = requestClaimErrors(canvas, file ? 'pending' : '', parent ?? '')

  async function submit() {
    if (!file || !parent) return
    setPinError(null)
    let cid: string
    try {
      cid = await pinFile(file, pinningEndpoint(), fetch, file.name)
    } catch (e) {
      setPinError(`Could not upload your Contribution: ${e instanceof Error ? e.message : String(e)}`)
      return
    }
    await onRequest(cid, parent)
  }

  return (
    <div className="request-claim" data-testid="request-claim">
      <div>
        <p className="step">1. Pick the image you remix</p>
        <RemixTree tree={tree} selected={parent} onSelect={setParent} />
      </div>
      <div>
        <p className="step">2. Upload your Contribution</p>
        <label className={`dropzone dropzone-small${previewUrl ? ' has-image' : ''}`}>
          {previewUrl ? <img src={previewUrl} alt="Contribution preview" /> : <span>Drop your remix here</span>}
          <input type="file" accept="image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
      </div>
      <div className="request-side">
        <div className="money-panel" data-testid="claim-preview">
          {preview.open ? (
            <>
              <div className="money-row"><span>If approved next (Claim {preview.claimNumber})</span><strong>{preview.percent}</strong></div>
              <p className="muted">{preview.shares} Shares · {preview.claimsLeft} Claims left</p>
              <div className="money-row"><span>Deposit, returned on approval or withdrawal</span><strong>{preview.deposit}</strong></div>
            </>
          ) : (
            <p>Every Claim of this Canvas is taken.</p>
          )}
        </div>
        {pinError && <p className="error" role="alert">{pinError}</p>}
        {wallet ? (
          <button className="btn btn-primary btn-large" disabled={busy || errors.length > 0} onClick={() => void submit()}>
            Request Claim
          </button>
        ) : (
          <button className="btn btn-primary btn-large" onClick={onConnect}>Connect wallet to request a Claim</button>
        )}
      </div>
    </div>
  )
}
