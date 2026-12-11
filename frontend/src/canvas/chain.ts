// The frontend's chain connection and protocol configuration, from the root
// .env (CARDANO_NETWORK) and .env.local (repo root; Vite reads env from there) (VITE_*). Everything VITE_* is
// bundled into public JS: use a throwaway, rate-limited key.

import {
  BlockfrostProvider,
  KoiosProvider,
  TxBuilder,
  type IFetcher,
  type ISubmitter,
} from '@meshsdk/core'
import {
  type PinningEndpoint,
  type ProtocolSettings,
  PINATA_PIN_FILE,
  canvasScript,
  ipfsUrl,
  parseHeader,
  readSettingsUtxo,
  settingsAddressFromPolicy,
  settingsNftUnitFromPolicy,
} from 'colab-pot-off-chain'
import type { Network } from '../wallet/network'

export type Chain = {
  network: Network
  networkId: 0 | 1
  provider: IFetcher & ISubmitter
  builder: TxBuilder
}

export function connectChain(network: Network, env: ImportMetaEnv = import.meta.env): Chain {
  // A Blockfrost-compatible URL (e.g. Demeter's, key in the hostname) wins, then a
  // Blockfrost project id, then keyless Koios (which can't serve the Claim history).
  const url = (env.VITE_BLOCKFROST_URL ?? '').trim()
  const key = (env.VITE_BLOCKFROST_PROJECT_ID ?? '').trim()
  const provider =
    url !== ''
      ? new BlockfrostProvider(url)
      : key !== ''
        ? new BlockfrostProvider(key)
        : new KoiosProvider(network === 'mainnet' ? 'api' : network)
  return {
    network,
    networkId: network === 'mainnet' ? 1 : 0,
    provider,
    builder: new TxBuilder({ network, provider: provider as never }),
  }
}

/** The Protocol settings policy id configured for this build, or null. */
export function settingsPolicyId(env: ImportMetaEnv = import.meta.env): string | null {
  const id = (env.VITE_SETTINGS_POLICY_ID ?? '').trim().toLowerCase()
  return /^[0-9a-f]{56}$/.test(id) ? id : null
}

/** The configured pinning endpoint (Pinata unless overridden). */
export function pinningEndpoint(env: ImportMetaEnv = import.meta.env): PinningEndpoint {
  const url = (env.VITE_IPFS_PIN_URL ?? '').trim() || PINATA_PIN_FILE
  return { url, headers: parseHeader(env.VITE_IPFS_PIN_HEADER) }
}

/**
 * Images are pinned to Pinata, so its gateway serves them first. The ipfs.io
 * default rate-limits browsers (HTTP 429) and left Canvas images blank.
 */
export const DEFAULT_IMAGE_GATEWAY = 'https://gateway.pinata.cloud/ipfs/'

export function imageUrl(cid: string, env: ImportMetaEnv = import.meta.env): string {
  return ipfsUrl(cid, (env.VITE_IPFS_GATEWAY ?? '').trim() || DEFAULT_IMAGE_GATEWAY)
}

/** The Settings UTxO and its current values, read through the provider. */
export async function loadProtocol(chain: Chain, policyId: string) {
  const unit = settingsNftUnitFromPolicy(policyId)
  const holders = await chain.provider.fetchAddressUTxOs(settingsAddressFromPolicy(policyId, chain.networkId), unit)
  const utxo = holders.find((u) => u.output.amount.some((a) => a.unit === unit && a.quantity === '1'))
  if (!utxo) throw new Error('The Protocol settings UTxO was not found on this network')
  const settings: ProtocolSettings = readSettingsUtxo(utxo, chain.networkId).current
  return { utxo, settings, script: canvasScript(policyId) }
}

/** What the confirmation poll needs from a provider. */
export type TxLookup = Pick<IFetcher, 'fetchTxInfo'>

export const CONFIRM_POLL_MS = 5_000
export const CONFIRM_TIMEOUT_MS = 180_000

/**
 * Resolve once the provider has indexed the transaction, so a re-read sees its
 * outputs. Polls every 5 s; the provider answers "not found" until then.
 * Returns false (does not throw) if it is still unseen after 3 minutes.
 */
export async function waitForTx(
  provider: TxLookup,
  txHash: string,
  { pollMs = CONFIRM_POLL_MS, timeoutMs = CONFIRM_TIMEOUT_MS, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) } = {},
): Promise<boolean> {
  for (let waited = 0; waited <= timeoutMs; waited += pollMs) {
    try {
      if (await provider.fetchTxInfo(txHash)) return true
    } catch {
      // Not indexed yet (404) or a transient error: keep polling.
    }
    await sleep(pollMs)
  }
  return false
}

/** Status text while a submitted transaction waits for the chain. */
export const CONFIRMING = 'Submitted. Waiting for the chain to confirm it (usually under a minute)…'
/** Shown when the wait times out; the transaction may still land. */
export const CONFIRM_SLOW = 'still unconfirmed after 3 minutes. It may land shortly: refresh before trying again.'
