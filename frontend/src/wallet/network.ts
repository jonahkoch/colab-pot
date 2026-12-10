// Pure helpers for matching a CIP-30 wallet to the app's network.
// CIP-30 getNetworkId() returns 0 for every testnet (preview, preprod, devnet)
// and 1 for mainnet, so a wallet can only be checked at that granularity.

export type Network = 'preview' | 'preprod' | 'mainnet'

const NETWORKS: readonly Network[] = ['preview', 'preprod', 'mainnet']

/** The app's network from CARDANO_NETWORK; defaults to preprod (hackathon target). */
export function appNetwork(raw: string | undefined): Network {
  const value = (raw ?? '').trim().toLowerCase()
  return (NETWORKS as readonly string[]).includes(value) ? (value as Network) : 'preprod'
}

/** CIP-30 network id expected for a network: 1 for mainnet, 0 for any testnet. */
export function expectedNetworkId(network: Network): 0 | 1 {
  return network === 'mainnet' ? 1 : 0
}

/** A human-readable mismatch message, or null when the wallet is on the right network. */
export function networkMismatch(walletNetworkId: number, network: Network): string | null {
  if (walletNetworkId === expectedNetworkId(network)) return null
  const walletSide = walletNetworkId === 1 ? 'mainnet' : 'a testnet'
  return `Your wallet is on ${walletSide}. Switch it to ${network} to use coLab Pot.`
}

/** Shorten a bech32 address for display: addr_test1qz…k3xq. */
export function shortAddress(address: string, head = 12, tail = 6): string {
  if (address.length <= head + tail + 1) return address
  return `${address.slice(0, head)}…${address.slice(-tail)}`
}
