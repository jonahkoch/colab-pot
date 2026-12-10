import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { nodePolyfills } from 'vite-plugin-node-polyfills'

// The frontend reads CARDANO_NETWORK from the shared root .env (the
// cardano-init connection seam), so one line picks the network for every
// component. Only CARDANO_NETWORK and VITE_* vars reach the browser bundle.
export default defineConfig({
  envDir: '..',
  envPrefix: ['VITE_', 'CARDANO_NETWORK'],
  // MeshJS uses Node built-ins (Buffer, crypto, stream) in the browser.
  plugins: [react(), nodePolyfills({ include: ['buffer', 'crypto', 'stream', 'util', 'vm'], globals: { Buffer: true } })],
  resolve: {
    // colab-pot-off-chain is linked from ../off-chain and brings its own
    // node_modules: use one copy of MeshJS for the wallet and the builder.
    dedupe: ['@meshsdk/core', 'react', 'react-dom'],
    // The polyfill plugin injects these shims into every module, including
    // ../off-chain's, which can't resolve them from there.
    alias: Object.fromEntries(
      ['buffer', 'global', 'process'].map((shim) => [
        `vite-plugin-node-polyfills/shims/${shim}`,
        fileURLToPath(new URL(`./node_modules/vite-plugin-node-polyfills/shims/${shim}`, import.meta.url)),
      ]),
    ),
  },
  optimizeDeps: {
    include: ['colab-pot-off-chain', 'blakejs'],
  },
})
