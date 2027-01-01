import React from 'react'
import { createRoot } from 'react-dom/client'
import { ConnectionProvider } from '@solana/wallet-adapter-react'
import App from './App'
import './styles.css'
import { RPC_ENDPOINTS, RPC_WS_ENDPOINT, rpcFetch } from './lib/rpc'

const endpoint = import.meta.env.VITE_SOLANA_RPC_URL || RPC_ENDPOINTS[0]

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ConnectionProvider endpoint={endpoint} config={{ commitment: 'confirmed', disableRetryOnRateLimit: true, fetch: rpcFetch, wsEndpoint: RPC_WS_ENDPOINT }}>
      <App />
    </ConnectionProvider>
  </React.StrictMode>,
)
