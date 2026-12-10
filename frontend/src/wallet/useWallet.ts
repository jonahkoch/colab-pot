import { BrowserWallet } from '@meshsdk/core'
import { useCallback, useState } from 'react'
import { appNetwork, networkMismatch } from './network'

export type InstalledWallet = { id: string; name: string; icon: string }

export type WalletState =
  | { status: 'disconnected' }
  | { status: 'connecting'; walletId: string }
  | { status: 'connected'; walletId: string; walletName: string; address: string; wallet: BrowserWallet }
  | { status: 'error'; message: string }

export const NETWORK = appNetwork(import.meta.env.CARDANO_NETWORK)

/** CIP-30 wallets the browser has injected into window.cardano. */
export function installedWallets(): InstalledWallet[] {
  try {
    return BrowserWallet.getInstalledWallets().map(({ id, name, icon }) => ({ id, name, icon }))
  } catch {
    return []
  }
}

/** Connect / disconnect a CIP-30 wallet and expose its change address. */
export function useWallet() {
  const [state, setState] = useState<WalletState>({ status: 'disconnected' })

  const connect = useCallback(async (walletId: string) => {
    setState({ status: 'connecting', walletId })
    try {
      const wallet = await BrowserWallet.enable(walletId)
      const mismatch = networkMismatch(await wallet.getNetworkId(), NETWORK)
      if (mismatch) {
        setState({ status: 'error', message: mismatch })
        return
      }
      const address = await wallet.getChangeAddress()
      const walletName = installedWallets().find((w) => w.id === walletId)?.name ?? walletId
      setState({ status: 'connected', walletId, walletName, address, wallet })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setState({ status: 'error', message: `Could not connect: ${message}` })
    }
  }, [])

  const disconnect = useCallback(() => setState({ status: 'disconnected' }), [])

  return { state, connect, disconnect }
}
