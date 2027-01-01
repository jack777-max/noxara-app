export type Route = 'meteora' | 'pump'
export type Pair = 'SOL' | 'USDC' | 'USDT'
export const PAIR_MINTS: Record<Pair,string> = {
  SOL:'So11111111111111111111111111111111111111112',
  USDC:'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  USDT:'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
}
export const PAIR_DECIMALS: Record<Pair,number> = { SOL:9, USDC:6, USDT:6 }
/** pump.fun quote control admits SOL and USDC only, USDT is not listed. */
export function pairLive(route:Route,pair:Pair){ return route==='meteora' || pair!=='USDT' }

/** Noxara platform fee receiving wallet on Solana. Wallet, not a token CA. */
export const PLATFORM_WALLET = 'HW276Eu766oxVswfKYHJzuqYD9HTHc4LE3KBU417ARxE'

export interface FeeSplit {
  creator: number
  buybackBurn: number
  holderRewards: number
  treasury: number
  team: number
}

export interface LaunchForm {
  name: string
  symbol: string
  description: string
  metadataUri: string
  website: string
  twitter: string
  telegram: string
  route: Route
  pair?: Pair
  initialBuySol: string
  split: FeeSplit
  treasuryWallet: string
  teamWallet: string
}

export const ROUTE_FEES = {
  meteora: { traderPct: 3, creatorPct: 2.088, label: 'Meteora DBC' },
  pump: { traderPct: 1.25, creatorPct: 0.3, label: 'pump.fun' },
} as const

export function splitTotal(split: FeeSplit) {
  return split.creator + split.buybackBurn + split.holderRewards + split.treasury + split.team
}
