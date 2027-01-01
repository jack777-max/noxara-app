import type { DynamicBondingCurveClient } from '@meteora-ag/dynamic-bonding-curve-sdk'
import { PublicKey } from '@solana/web3.js'

const NATIVE_MINT = 'So11111111111111111111111111111111111111112'

interface DbcPoolRow {
  address?: string
  token_x?: { address?: string }
  token_y?: { address?: string }
}

// getPoolByBaseMint uses getProgramAccounts, which every keyless public RPC
// now gates behind a token or paid plan. Meteora's official DBC data API
// finds the pool address by mint with no auth, then the SDK reads the pool
// account itself over normal RPC. GPA stays as a last fallback.
export async function findMeteoraPool(
  client: DynamicBondingCurveClient,
  mint: PublicKey,
): Promise<{ publicKey: PublicKey; account: unknown } | null> {
  try {
    const url = `https://dbc.datapi.meteora.ag/pools?filter_by=${encodeURIComponent(`token_x=${mint.toBase58()}`)}`
    const response = await fetch(url)
    if (response.ok) {
      const body = await response.json() as { data?: DbcPoolRow[] }
      const rows = (body.data ?? []).filter(row => row.address && row.token_x?.address === mint.toBase58())
      const chosen = rows.find(row => row.token_y?.address === NATIVE_MINT) ?? rows[0]
      if (chosen?.address) {
        const poolAddress = new PublicKey(chosen.address)
        const account = await client.state.getPool(poolAddress)
        if (account) return { publicKey: poolAddress, account }
      }
      // Empty rows can mean the data API has not indexed a just launched
      // pool yet, so still try the on-chain lookup below.
    }
  } catch {
    // Fall through to the GPA lookup below.
  }
  try {
    const pool = await client.state.getPoolByBaseMint(mint)
    return pool ? { publicKey: pool.publicKey, account: pool.account } : null
  } catch {
    // GPA is gated on keyless public RPCs. Treat as not found rather than
    // failing the whole claim or trade check for the other venue.
    return null
  }
}
