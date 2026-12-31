/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SOLANA_RPC_URL?: string
  readonly VITE_METEORA_DBC_CONFIG?: string
  readonly VITE_NOXARA_FEE_CLAIMER?: string
  readonly VITE_NOXARA_VAULT?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
