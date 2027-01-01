import { pairToMarket, type TokenMarket } from './tokenDetail.ts'

export interface BoardCoin {
  mint: string
  name: string
  symbol: string
  route: 'meteora' | 'pump'
  wallet: string
  deployedAt: number | null
  market: TokenMarket | null
}

export interface CoinBoard {
  king: BoardCoin | null
  newest: BoardCoin[]
  volume: BoardCoin[]
  active: BoardCoin[]
}

/** Venues a coin only reaches after leaving its bonding curve. */
const GRADUATED_DEX = new Set(['pumpswap', 'raydium', 'orca', 'raydium-clmm', 'raydium-cpmm'])

export function isGraduated(coin: BoardCoin): boolean {
  return !!coin.market && GRADUATED_DEX.has(coin.market.dexId.toLowerCase())
}

function createdAt(coin: BoardCoin): number {
  return coin.market?.pairCreatedAt ?? coin.deployedAt ?? 0
}

/**
 * Launchpad style board from real DexScreener data.
 * King of the hill is the highest market cap still on its curve.
 * New is newest pair first, Volume is highest 24h volume first,
 * Active is most 24h trades first, like Pons and pump.fun boards.
 */
export function buildCoinBoard(coins: BoardCoin[]): CoinBoard {
  const onCurve = coins.filter(c => !isGraduated(c))
  const king = onCurve
    .filter(c => (c.market?.marketCapUsd ?? 0) > 0)
    .sort((a, b) => (b.market!.marketCapUsd ?? 0) - (a.market!.marketCapUsd ?? 0))[0] ?? null
  const newest = [...coins].sort((a, b) => createdAt(b) - createdAt(a))
  const volume = coins
    .filter(c => (c.market?.volume24hUsd ?? 0) > 0)
    .sort((a, b) => (b.market!.volume24hUsd ?? 0) - (a.market!.volume24hUsd ?? 0))
  const active = coins
    .filter(c => (c.market?.txns24h ?? 0) > 0)
    .sort((a, b) => (b.market!.txns24h ?? 0) - (a.market!.txns24h ?? 0))
  return { king, newest, volume, active }
}

/** One DexScreener call for every board coin, deepest pair per mint. */
export async function fetchBoardMarkets(
  mints: string[],
  fetchFn: typeof fetch = fetch,
): Promise<Map<string, TokenMarket>> {
  const out = new Map<string, TokenMarket>()
  const unique = [...new Set(mints.filter(Boolean))].slice(0, 30)
  if (!unique.length) return out
  const r = await fetchFn(`https://api.dexscreener.com/latest/dex/tokens/${unique.map(encodeURIComponent).join(',')}`)
  if (!r.ok) throw new Error('Market data could not be read right now.')
  const j = await r.json()
  const pairs: any[] = Array.isArray(j?.pairs) ? j.pairs : []
  for (const mint of unique) {
    const mine = pairs
      .filter(p => p?.chainId === 'solana' && p?.baseToken?.address === mint)
      .sort((a, b) => (Number(b?.liquidity?.usd) || 0) - (Number(a?.liquidity?.usd) || 0))
    if (mine.length) out.set(mint, pairToMarket(mine[0]))
  }
  return out
}
