import type { BrowserWallet, PlutusScript } from '@meshsdk/core'
import type { Canvas } from 'colab-pot-off-chain'
import { shortAddress } from '../wallet/network'
import { type Chain, imageUrl } from './chain'
import { CreatorControls } from './CreatorControls'
import { ShareBar } from './ShareBar'
import { canvasCard } from './view'

type Props = {
  canvases: Canvas[] | null
  error: string | null
  mainnet: boolean
  onOpen: () => void
  onSelect: (id: string) => void
  /** For the Creator controls: the chain, the canvas script, and the
   * connected wallet with its payment key hash (null when disconnected). */
  chain: Chain
  script: PlutusScript | null
  wallet: { wallet: BrowserWallet; keyHash: string } | null
  onChanged: () => void
}

/** The Canvas list: one card per Canvas, image first. */
export function CanvasList({ canvases, error, mainnet, onOpen, onSelect, chain, script, wallet, onChanged }: Props) {
  if (error) return <section className="empty"><h1>Canvases</h1><p className="error" role="alert">{error}</p></section>
  if (canvases === null) return <section className="empty"><h1>Canvases</h1><p>Loading Canvases…</p></section>
  const open = canvases.filter((c) => c.datum.state === 'open')
  if (open.length === 0)
    return (
      <section className="empty">
        <h1>Canvases</h1>
        <p>No Canvases yet. Open the first one.</p>
        <button className="btn btn-primary" onClick={onOpen}>Open Canvas</button>
      </section>
    )
  return (
    <section>
      <h1>Canvases</h1>
      <ul className="canvas-grid">
        {open.map((c) => {
          if (c.datum.state !== 'open') return null
          const card = canvasCard(c.datum, mainnet)
          return (
            <li key={c.id} className="canvas-card" data-testid="canvas-card">
              <button className="card-link" onClick={() => onSelect(c.id)} aria-label={`Canvas ${c.id.slice(0, 8)}`}>
              <div className="canvas-image">
                <img src={imageUrl(c.datum.seedImage)} alt="Seed image" loading="lazy" />
                <span className="price-tag">{card.price}</span>
              </div>
              <div className="canvas-body">
                <ShareBar bar={card.bar} />
                <p className="muted">
                  {card.claims} · Creator {shortAddress(c.datum.creator, 6, 4)}
                </p>
              </div>
              </button>
              {/* Outside the card link: its forms and buttons must not navigate. */}
              {wallet && script && wallet.keyHash === c.datum.creator && (
                <div className="canvas-body">
                  <CreatorControls canvas={c} chain={chain} script={script} wallet={wallet.wallet} onChanged={onChanged} />
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
