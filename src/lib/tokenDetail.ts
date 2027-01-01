export interface TokenMarket {
  name: string
  symbol: string
  imageUrl: string | null
  dexId: string
  pairAddress: string
  pairUrl: string
  priceUsd: number | null
  priceNative: number | null
  marketCapUsd: number | null
  liquidityUsd: number | null
  volume24hUsd: number | null
  priceChange24hPct: number | null
  txns24h: number | null
  pairCreatedAt: number | null
  quoteSymbol: string | null
}

function num(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v) : (v as number)
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

/** Pick the Solana pair with the deepest liquidity for this mint. */
export function pickBestPair(pairs: any[] | null | undefined, mint: string): any | null {
  if (!Array.isArray(pairs)) return null
  const mine = pairs.filter(p => p?.chainId === 'solana' && p?.baseToken?.address === mint)
  if (!mine.length) return null
  return mine.sort((a, b) => (num(b?.liquidity?.usd) ?? 0) - (num(a?.liquidity?.usd) ?? 0))[0]
}

export function pairToMarket(pair: any): TokenMarket {
  return {
    name: pair?.baseToken?.name || '',
    symbol: pair?.baseToken?.symbol || '',
    imageUrl: pair?.info?.imageUrl || null,
    dexId: pair?.dexId || '',
    pairAddress: pair?.pairAddress || '',
    pairUrl: pair?.url || '',
    priceUsd: num(pair?.priceUsd),
    priceNative: num(pair?.priceNative),
    marketCapUsd: num(pair?.marketCap) ?? num(pair?.fdv),
    liquidityUsd: num(pair?.liquidity?.usd),
    volume24hUsd: num(pair?.volume?.h24),
    priceChange24hPct: num(pair?.priceChange?.h24),
    txns24h: pair?.txns?.h24 ? (num(pair.txns.h24.buys) ?? 0) + (num(pair.txns.h24.sells) ?? 0) : null,
    pairCreatedAt: num(pair?.pairCreatedAt),
    quoteSymbol: pair?.quoteToken?.symbol || null,
  }
}

/** Real market data from DexScreener. Null means pair not indexed yet. */
export async function fetchTokenMarket(mint: string, fetchFn: typeof fetch = fetch): Promise<TokenMarket | null> {
  const r = await fetchFn(`https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(mint)}`)
  if (!r.ok) throw new Error('Market data could not be read right now.')
  const j = await r.json()
  const pair = pickBestPair(j?.pairs, mint)
  return pair ? pairToMarket(pair) : null
}

export function chartEmbedUrl(pairAddress: string): string {
  return `https://dexscreener.com/solana/${pairAddress}?embed=1&theme=dark&trades=0&info=0`
}

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

/** Shareable Noxara coin path, for example /coin/<mint>. */
export function coinPath(mint: string): string {
  return `/coin/${mint}`
}

export function coinUrl(mint: string, origin = 'https://noxasol.fun'): string {
  return `${origin.replace(/\/$/, '')}${coinPath(mint)}`
}

/** Mint from a /coin/<mint> deep link, or null for any other path. */
export function parseCoinPath(pathname: string): string | null {
  const m = pathname.match(/^\/coin\/([^/]+)\/?$/)
  if (!m) return null
  let mint = m[1]
  try { mint = decodeURIComponent(mint) } catch { return null }
  return BASE58.test(mint) ? mint : null
}

export function fmtUsd(v: number | null): string {
  if (v === null) return '—'
  if (v > 0 && v < 0.01) return `$${v.toPrecision(3)}`
  return `$${v.toLocaleString(undefined, { maximumFractionDigits: 2 })}`
}
