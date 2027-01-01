import type { BoardCoin } from './coinBoard.ts'
import { ROUTE_FEES } from './types.ts'

export interface HomeStats {
  totalVolumeUsd: number | null
  earnedByCreatorsUsd: number | null
  launched: number
  trades24h: number | null
  traders: number | null
  volume24hUsd: number | null
}

/**
 * Live home stats from real DexScreener pair data for known Noxara coins.
 * DexScreener only exposes rolling 24h volume and trade counts, not lifetime
 * volume or unique traders, so those stay null and render as a dash.
 * Earned by creators is the 24h creator fee implied by each coin route rate.
 */
export function computeHomeStats(coins: BoardCoin[]): HomeStats {
  const read = coins.filter(c => c.market && c.market.volume24hUsd !== null)
  const complete = coins.length > 0 && read.length === coins.length
  if (!complete) {
    return { totalVolumeUsd: null, earnedByCreatorsUsd: null, launched: coins.length, trades24h: null, traders: null, volume24hUsd: null }
  }
  const volume24hUsd = read.reduce((a, c) => a + (c.market!.volume24hUsd ?? 0), 0)
  const earnedByCreatorsUsd = read.reduce(
    (a, c) => a + (c.market!.volume24hUsd ?? 0) * ROUTE_FEES[c.route].creatorPct / 100, 0)
  const tradesKnown = read.every(c => c.market!.txns24h !== null)
  return {
    totalVolumeUsd: null,
    earnedByCreatorsUsd,
    launched: coins.length,
    trades24h: tradesKnown ? read.reduce((a, c) => a + (c.market!.txns24h ?? 0), 0) : null,
    traders: null,
    volume24hUsd,
  }
}
