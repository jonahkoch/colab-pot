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
})
