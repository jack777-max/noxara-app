export type Route = 'meteora' | 'pump'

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
