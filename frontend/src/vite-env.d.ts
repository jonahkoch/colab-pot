/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly CARDANO_NETWORK?: string
  /** Policy id of the Protocol settings instance on this network. */
  readonly VITE_SETTINGS_POLICY_ID?: string
  /** Blockfrost project id for chain reads; blank uses public Koios. Bundled: not secret. */
  readonly VITE_BLOCKFROST_URL?: string
  readonly VITE_BLOCKFROST_PROJECT_ID?: string
  /** IPFS pinning endpoint; blank uses Pinata (needs VITE_IPFS_PIN_HEADER). */
  readonly VITE_IPFS_PIN_URL?: string
  /** Auth header line for it, e.g. "project_id: ipfs…". Bundled: not secret. */
  readonly VITE_IPFS_PIN_HEADER?: string
  /** IPFS gateway for showing images; blank uses Pinata's public gateway. */
  readonly VITE_IPFS_GATEWAY?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
