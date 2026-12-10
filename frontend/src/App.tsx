import { deserializeAddress } from '@meshsdk/core'
import { type Canvas, listCanvases } from 'colab-pot-off-chain'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { CanvasDetail } from './canvas/CanvasDetail'
import { CanvasList } from './canvas/CanvasList'
import { connectChain, loadProtocol, settingsPolicyId } from './canvas/chain'
import { MyShares } from './canvas/MyShares'
import { OpenCanvas, type Protocol } from './canvas/OpenCanvas'
import { installedWallets, NETWORK, useWallet } from './wallet/useWallet'
import { shortAddress } from './wallet/network'

const chain = connectChain(NETWORK)
const SETTINGS_POLICY = settingsPolicyId()

type Page = 'canvases' | 'open' | 'shares' | { canvas: string }

export default function App() {
  const [page, setPage] = useState<Page>('canvases')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const { state, connect, disconnect } = useWallet()
  // Wallet extensions inject on load; re-read whenever the drawer opens.
  const wallets = useMemo(() => (drawerOpen ? installedWallets() : []), [drawerOpen])

  const [protocol, setProtocol] = useState<Protocol | null>(null)
  const [canvases, setCanvases] = useState<Canvas[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(
    SETTINGS_POLICY ? null : `coLab Pot isn't deployed on ${NETWORK} in this build: set VITE_SETTINGS_POLICY_ID.`,
  )

  const refresh = useCallback(async () => {
    if (!SETTINGS_POLICY) return
    try {
      const p = await loadProtocol(chain, SETTINGS_POLICY)
      setProtocol(p)
      setCanvases(await listCanvases(chain.provider, p.script, chain.networkId))
      setLoadError(null)
    } catch (e) {
      setLoadError(`Could not read Canvases on ${NETWORK}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }, [])
  useEffect(() => { void refresh() }, [refresh])

  const creatorWallet = useMemo(
    () =>
      state.status === 'connected'
        ? { wallet: state.wallet, keyHash: deserializeAddress(state.address).pubKeyHash }
        : null,
    [state],
  )

  const walletLabel =
    state.status === 'connected' ? shortAddress(state.address, 10, 4) : 'Connect wallet'

  return (
    <>
      <nav className="nav">
        <span className="nav-brand">coLab</span>
        <div className="nav-links">
          <a href="#" aria-current={page === 'canvases' ? 'page' : undefined} onClick={(e) => { e.preventDefault(); setPage('canvases') }}>
            Canvases
          </a>
          <a href="#" aria-current={page === 'open' ? 'page' : undefined} onClick={(e) => { e.preventDefault(); setPage('open') }}>
            Open Canvas
          </a>
          <a href="#" aria-current={page === 'shares' ? 'page' : undefined} onClick={(e) => { e.preventDefault(); setPage('shares') }}>
            My Shares
          </a>
        </div>
        <span className="network-badge">{NETWORK}</span>
        <button className={state.status === 'connected' ? 'btn' : 'btn btn-primary'} onClick={() => setDrawerOpen(true)}>
          {walletLabel}
        </button>
      </nav>

      <main>
        {typeof page === 'object' ? (
          (() => {
            const canvas = canvases?.find((c) => c.id === page.canvas)
            return canvas && protocol ? (
              <CanvasDetail
                key={canvas.id}
                chain={chain}
                protocol={protocol}
                canvas={canvas}
                wallet={state.status === 'connected' ? state.wallet : null}
                walletAddress={state.status === 'connected' ? state.address : null}
                onConnect={() => setDrawerOpen(true)}
                onChanged={() => void refresh()}
              />
            ) : (
              <section className="empty"><h1>Canvas</h1><p>Loading the Canvas…</p></section>
            )
          })()
        ) : page === 'shares' ? (
          <MyShares
            chain={chain}
            protocol={protocol}
            canvases={canvases}
            wallet={state.status === 'connected' ? state.wallet : null}
            onConnect={() => setDrawerOpen(true)}
            onSelect={(id) => setPage({ canvas: id })}
            onChanged={() => void refresh()}
          />
        ) : page === 'canvases' ? (
          <CanvasList
            canvases={canvases}
            error={loadError}
            mainnet={NETWORK === 'mainnet'}
            onOpen={() => setPage('open')}
            onSelect={(id) => setPage({ canvas: id })}
            chain={chain}
            script={protocol?.script ?? null}
            wallet={creatorWallet}
            onChanged={() => {
              // Give the indexer a moment, then re-read the Canvases.
              setTimeout(() => { void refresh() }, 20_000)
            }}
          />
        ) : protocol ? (
          <OpenCanvas
            chain={chain}
            protocol={protocol}
            wallet={state.status === 'connected' ? state.wallet : null}
            onConnect={() => setDrawerOpen(true)}
            onOpened={() => {
              // Give the indexer a moment, then show the new Canvas in the list.
              setTimeout(() => { void refresh().then(() => setPage('canvases')) }, 20_000)
            }}
          />
        ) : (
          <section className="empty">
            <h1>Open Canvas</h1>
            <p className={loadError ? 'error' : undefined}>{loadError ?? 'Loading Protocol settings…'}</p>
          </section>
        )}
      </main>

      {drawerOpen && (
        <>
          <div className="drawer-backdrop" onClick={() => setDrawerOpen(false)} />
          <aside className="drawer-right" aria-label="Wallet">
            <div className="drawer-header">
              <h2>Wallet</h2>
              <button className="btn" onClick={() => setDrawerOpen(false)} aria-label="Close">×</button>
            </div>

            {state.status === 'connected' ? (
              <>
                <p className="muted">Connected with {state.walletName} on {NETWORK}</p>
                <div className="address" data-testid="wallet-address">{state.address}</div>
                <button className="btn" onClick={disconnect}>Disconnect</button>
                <h2>My Shares</h2>
                <p className="muted">Your Shares in each Canvas, and Redemption after a Sale.</p>
                <button className="btn" onClick={() => { setDrawerOpen(false); setPage('shares') }}>Open My Shares</button>
              </>
            ) : (
              <>
                {state.status === 'error' && <p className="error" role="alert">{state.message}</p>}
                {wallets.length === 0 ? (
                  <p className="muted">
                    No Cardano wallet found. Install a CIP-30 wallet such as Eternl or Lace, set it to {NETWORK}, then reload.
                  </p>
                ) : (
                  <ul className="wallet-list">
                    {wallets.map((w) => (
                      <li key={w.id}>
                        <button className="btn" disabled={state.status === 'connecting'} onClick={() => connect(w.id)}>
                          <img src={w.icon} alt="" />
                          {state.status === 'connecting' && state.walletId === w.id ? 'Connecting…' : w.name}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </aside>
        </>
      )}
    </>
  )
}
