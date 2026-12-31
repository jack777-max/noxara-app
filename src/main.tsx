import React from 'react'
import { createRoot } from 'react-dom/client'
import { ConnectionProvider } from '@solana/wallet-adapter-react'
import App from './App'
import './styles.css'

const endpoint = import.meta.env.VITE_SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com'

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ConnectionProvider endpoint={endpoint}>
      <App />
    </ConnectionProvider>
  </React.StrictMode>,
)
