/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly CARDANO_NETWORK?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
