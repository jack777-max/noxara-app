import type { DynamicBondingCurveClient } from '@meteora-ag/dynamic-bonding-curve-sdk'
import { PublicKey } from '@solana/web3.js'

const NATIVE_MINT = 'So11111111111111111111111111111111111111112'

interface DbcPoolRow {
  address?: string
  token_x?: { address?: string }
  token_y?: { address?: string }
}

interface DexPairRow {
  chainId?: string
  dexId?: string
  pairAddress?: string
  baseToken?: { address?: string }
  quoteToken?: { address?: string }
}

async function verifyPool(
  client: DynamicBondingCurveClient,
  mint: PublicKey,
  poolAddressText: string,
): Promise<{ publicKey: PublicKey; account: unknown } | null> {
  try {
    const poolAddress = new PublicKey(poolAddressText)
    const account = await client.state.getPool(poolAddress)
    if (!account) return null
    const raw = account as unknown as {
      poolState?: { baseMint?: PublicKey }
      baseMint?: PublicKey
    }
    const baseMint = raw.poolState?.baseMint ?? raw.baseMint
    // Never trust an index row blindly: the on-chain pool must name this mint.
    if (baseMint && !baseMint.equals(mint)) return null
    return { publicKey: poolAddress, account }
  } catch {
    return null
  }
}

async function poolFromDbcApi(
  client: DynamicBondingCurveClient,
  mint: PublicKey,
): Promise<{ publicKey: PublicKey; account: unknown } | null> {
  try {
    const url = `https://dbc.datapi.meteora.ag/pools?filter_by=${encodeURIComponent(`token_x=${mint.toBase58()}`)}`
    const response = await fetch(url)
    if (!response.ok) return null
    const body = await response.json() as { data?: DbcPoolRow[] }
    const rows = (body.data ?? []).filter(row => row.address && row.token_x?.address === mint.toBase58())
    const chosen = rows.find(row => row.token_y?.address === NATIVE_MINT) ?? rows[0]
    return chosen?.address ? verifyPool(client, mint, chosen.address) : null
  } catch {
    return null
  }
}

// A pool launched minutes ago may not be in Meteora's data API yet. That is
// exactly what Nas hit selling Outbot three minutes after deploy: the API
// returned no rows and the on-chain GPA fallback is gated on keyless RPCs.
// DexScreener indexes the pair faster, and its pair address is the DBC pool
// address, verified on chain above before use.
async function poolFromDexScreener(
  client: DynamicBondingCurveClient,
  mint: PublicKey,
): Promise<{ publicKey: PublicKey; account: unknown } | null> {
  try {
    const response = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${mint.toBase58()}`)
    if (!response.ok) return null
    const body = await response.json() as { pairs?: DexPairRow[] | null }
    const rows = (body.pairs ?? []).filter(row =>
      row.chainId === 'solana'
      && row.dexId === 'meteoradbc'
      && row.pairAddress
      && row.baseToken?.address === mint.toBase58())
    const chosen = rows.find(row => row.quoteToken?.address === NATIVE_MINT) ?? rows[0]
    return chosen?.pairAddress ? verifyPool(client, mint, chosen.pairAddress) : null
  } catch {
    return null
  }
}

// getPoolByBaseMint uses getProgramAccounts, which every keyless public RPC
// now gates behind a token or paid plan. Meteora's official DBC data API
// finds the pool address by mint with no auth, then the SDK reads the pool
// account itself over normal RPC. DexScreener covers fresh pools the data
// API has not indexed yet. GPA stays as a last fallback.
export async function findMeteoraPool(
  client: DynamicBondingCurveClient,
  mint: PublicKey,
): Promise<{ publicKey: PublicKey; account: unknown } | null> {
  const [fromApi, fromDex] = await Promise.all([
    poolFromDbcApi(client, mint),
    poolFromDexScreener(client, mint),
  ])
  if (fromApi) return fromApi
  if (fromDex) return fromDex
  try {
    const pool = await client.state.getPoolByBaseMint(mint)
    return pool ? { publicKey: pool.publicKey, account: pool.account } : null
  } catch {
    // GPA is gated on keyless public RPCs. Treat as not found rather than
    // failing the whole claim or trade check for the other venue.
    return null
  }
}
