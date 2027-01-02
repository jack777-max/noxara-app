import BN from 'bn.js'
import { DynamicBondingCurveClient } from '@meteora-ag/dynamic-bonding-curve-sdk'
import {
  OnlinePumpSdk, PUMP_SDK, bondingCurvePda, feeSharingConfigPda,
  hasCoinCreatorMigratedToSharingConfig,
} from '@pump-fun/pump-sdk'
import {
  ComputeBudgetProgram, Connection, PublicKey, Transaction,
} from '@solana/web3.js'
import type { WalletContextState } from '@solana/wallet-adapter-react'
import { PLATFORM_WALLET, type Route } from './types.ts'
export { PLATFORM_WALLET }
import { lamportsToSol, shareOf } from './claim.ts'
import { findMeteoraPool } from './meteoraPool.ts'
import { confirmSignature } from './rpc.ts'


export interface PlatformCoin {
  mint: string
  name: string
  symbol: string
  route: Route
}

/** Coins deployed through Noxara that the web knows about for everyone.
 * Launches from this browser are merged in by the caller. */
export const KNOWN_PLATFORM_COINS: PlatformCoin[] = [
  { mint: '6d6dJ8u55HYT4JZHPD4rtLixRUZ7J6zGfiV4EX5zpump', name: 'Post-Quantum SVM', symbol: 'SOLJR', route: 'pump' },
  { mint: 'VWYUy3tk4v5danbHP22bZ31FYcdDTqGasRpvwDqZboT', name: 'Outbot', symbol: 'BOT', route: 'meteora' },
  { mint: 'D1BQbTT6aP3pYuePrFbZNautzyDeNSnPrb8s3hGHmFee', name: 'Fee Market', symbol: 'FEE', route: 'pump' },
]

export interface PlatformFeeRow {
  coin: PlatformCoin
  /** Pool address for Meteora, bonding curve address for pump.fun. */
  sourceAccount: string | null
  /** Platform fee waiting for the platform wallet, in lamports. */
  claimableLamports: BN
  claimableBaseUnits: BN
  note: string
  error: string | null
}

export function mergePlatformCoins(
  known: PlatformCoin[],
  launches: Array<{ mint: string; name: string; symbol: string; route: Route }>,
): PlatformCoin[] {
  const byMint = new Map<string, PlatformCoin>()
  for (const c of known) byMint.set(c.mint, c)
  for (const r of launches) {
    if (!byMint.has(r.mint)) {
      byMint.set(r.mint, { mint: r.mint, name: r.name || 'Token', symbol: r.symbol, route: r.route })
    }
  }
  return [...byMint.values()]
}

export function totalClaimable(rows: PlatformFeeRow[]): BN {
  return rows.reduce((sum, r) => sum.add(r.claimableLamports), new BN(0))
}

async function checkMeteoraPlatform(
  connection: Connection, coin: PlatformCoin,
): Promise<PlatformFeeRow> {
  const client = new DynamicBondingCurveClient(connection, 'confirmed')
  const pool = await findMeteoraPool(client, new PublicKey(coin.mint))
  if (!pool) {
    return {
      coin, sourceAccount: null, claimableLamports: new BN(0),
      claimableBaseUnits: new BN(0), error: null,
      note: 'Meteora DBC pool not found yet. Fresh pools appear here once indexed.',
    }
  }
  const rawPool = pool.account as unknown as {
    config?: PublicKey
    poolState?: { config: PublicKey }
  }
  const configAddress = (rawPool.poolState ?? rawPool).config as PublicKey
  const [metrics, config] = await Promise.all([
    client.state.getPoolFeeMetrics(pool.publicKey),
    client.state.getPoolConfig(configAddress),
  ])
  const feeClaimer = (config as unknown as { feeClaimer?: PublicKey } | null)?.feeClaimer
  if (feeClaimer && feeClaimer.toBase58() !== PLATFORM_WALLET) {
    return {
      coin, sourceAccount: pool.publicKey.toBase58(),
      claimableLamports: new BN(0), claimableBaseUnits: new BN(0), error: null,
      note: `Partner fee on this pool goes to ${feeClaimer.toBase58()}, not the Noxara platform wallet, so nothing here is claimable by Noxara.`,
    }
  }
  return {
    coin, sourceAccount: pool.publicKey.toBase58(),
    claimableLamports: metrics.current.partnerQuoteFee,
    claimableBaseUnits: metrics.current.partnerBaseFee, error: null,
    note: 'Meteora DBC partner fee, 0.312% of volume, waiting in the pool for the platform wallet.',
  }
}

async function checkPumpPlatform(
  connection: Connection, coin: PlatformCoin,
): Promise<PlatformFeeRow> {
  const mint = new PublicKey(coin.mint)
  const curveAddress = bondingCurvePda(mint)
  const accountInfo = await connection.getAccountInfo(curveAddress, 'confirmed')
  if (!accountInfo) {
    return {
      coin, sourceAccount: null, claimableLamports: new BN(0),
      claimableBaseUnits: new BN(0), error: null,
      note: 'pump.fun bonding curve not found for this CA yet.',
    }
  }
  const curve = PUMP_SDK.decodeBondingCurveNullable(accountInfo as never)
  if (!curve) throw new Error('pump.fun bonding curve could not be read.')
  const sharing = hasCoinCreatorMigratedToSharingConfig({ mint, creator: curve.creator })
  if (!sharing) {
    return {
      coin, sourceAccount: curveAddress.toBase58(),
      claimableLamports: new BN(0), claimableBaseUnits: new BN(0), error: null,
      note: 'No platform fee is waiting for this coin right now.',
    }
  }
  const configInfo = await connection.getAccountInfo(feeSharingConfigPda(mint), 'confirmed')
  if (!configInfo) throw new Error('Fee sharing config account was not found on chain.')
  const config = PUMP_SDK.decodeSharingConfig(configInfo as never)
  const mine = config.shareholders.find(s => s.address.toBase58() === PLATFORM_WALLET)
  if (!mine) {
    return {
      coin, sourceAccount: curveAddress.toBase58(),
      claimableLamports: new BN(0), claimableBaseUnits: new BN(0), error: null,
      note: 'pump.fun fee sharing is set on this coin, but the platform wallet is not a registered shareholder.',
    }
  }
  const online = new OnlinePumpSdk(connection)
  const minimum = await online.getMinimumDistributableFee(mint)
  return {
    coin, sourceAccount: curveAddress.toBase58(),
    claimableLamports: shareOf(minimum.distributableFees, mine.shareBps),
    claimableBaseUnits: new BN(0), error: null,
    note: 'pump.fun fee sharing, platform fee waiting in the creator fee vault.',
  }
}

/** Reads the waiting platform fee for every known Noxara coin on chain.
 * One coin failing never hides the others. */
export async function checkPlatformFees(
  connection: Connection, coins: PlatformCoin[],
): Promise<PlatformFeeRow[]> {
  return Promise.all(coins.map(async coin => {
    try {
      return coin.route === 'meteora'
        ? await checkMeteoraPlatform(connection, coin)
        : await checkPumpPlatform(connection, coin)
    } catch (e) {
      return {
        coin, sourceAccount: null, claimableLamports: new BN(0),
        claimableBaseUnits: new BN(0),
        note: 'Platform fee for this coin could not be read right now.',
        error: e instanceof Error ? e.message : String(e),
      }
    }
  }))
}

export interface PlatformClaimResult {
  coin: PlatformCoin
  lamports: BN
  signature: string
}

/** Claims the waiting platform fee from every pool that has some.
 * Simulates each claim first, the platform wallet signs each one,
 * and every signature is reported. Nothing is sent if the wallet
 * is not the platform wallet or holds no SOL for gas. */
export async function claimAllPlatformFees(args: {
  connection: Connection
  wallet: WalletContextState
  coins: PlatformCoin[]
  onStatus: (message: string) => void
}): Promise<PlatformClaimResult[]> {
  const wallet = args.wallet.publicKey
  if (!wallet || !args.wallet.signTransaction) throw new Error('Connect the platform wallet first.')
  if (wallet.toBase58() !== PLATFORM_WALLET) {
    throw new Error(`Connected wallet is not the Noxara platform wallet. Connect ${PLATFORM_WALLET} to claim platform fees.`)
  }
  args.onStatus('Checking platform fee on every Noxara coin on chain...')
  const rows = await checkPlatformFees(args.connection, args.coins)
  const waiting = rows.filter(r => r.sourceAccount && !r.claimableLamports.isZero())
  if (!waiting.length) throw new Error('No platform fee is waiting in any pool right now.')
  const total = totalClaimable(waiting)
  const gasBalance = await args.connection.getBalance(wallet, 'confirmed').catch(() => null)
  if (gasBalance !== null && gasBalance < 10_000) {
    throw new Error(`Platform fee waiting is ${lamportsToSol(total)} SOL, but the platform wallet holds almost no SOL to pay claim transaction gas, and the waiting fee cannot pay its own gas. Send a little SOL to the platform wallet first, then claim all.`)
  }
  const results: PlatformClaimResult[] = []
  for (const row of waiting) {
    args.onStatus(`Claiming ${lamportsToSol(row.claimableLamports)} SOL platform fee from ${row.coin.name} $${row.coin.symbol}...`)
    // A blockhash can die between simulation, wallet approval, and
    // broadcast, or a lagging RPC can reject a valid one. That is how a
    // signed claim failed on 2 Jan 2027 without ever landing. Rebuild
    // with a fresh blockhash and ask for a new signature instead of
    // leaving the user with a dead approval.
    let signature: string | null = null
    for (let attempt = 1; attempt <= 3 && !signature; attempt++) {
      let tx: Transaction
      if (row.coin.route === 'meteora') {
        const client = new DynamicBondingCurveClient(args.connection, 'confirmed')
        tx = await client.partner.claimPartnerTradingFeeToReceiver({
          feeClaimer: wallet,
          payer: wallet,
          pool: new PublicKey(row.sourceAccount!),
          maxBaseAmount: row.claimableBaseUnits,
          maxQuoteAmount: row.claimableLamports,
          receiver: wallet,
        })
      } else {
        const online = new OnlinePumpSdk(args.connection)
        const result = await online.buildDistributeCreatorFeesInstructions(
          new PublicKey(row.coin.mint), { payer: wallet },
        )
        tx = new Transaction().add(
          ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
          ...result.instructions,
        )
      }
      const latest = await args.connection.getLatestBlockhash('confirmed')
      tx.feePayer = wallet
      tx.recentBlockhash = latest.blockhash
      const size = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length
      if (size > 1232) {
        throw new Error(`Claim transaction for ${row.coin.symbol} is too large to send in one piece. Nothing was sent for that coin.`)
      }
      const sim = await args.connection.simulateTransaction(tx)
      if (sim.value.err) {
        if (sim.value.err === 'BlockhashNotFound' && attempt < 3) continue
        throw new Error(`Claim simulation for ${row.coin.symbol} did not pass, so nothing was sent for that coin. Check platform earnings again, keep a little SOL for gas, then claim once more.`)
      }
      args.onStatus(attempt === 1
        ? `Simulation clean for ${row.coin.symbol}. Waiting for platform wallet signature...`
        : `Blockhash expired before broadcast, nothing was sent. Rebuilt ${row.coin.symbol} claim, please approve again in your wallet...`)
      const signed = await args.wallet.signTransaction(tx)
      try {
        // Simulation already passed, skip the second preflight that a
        // lagging RPC can fail with BlockhashNotFound after approval.
        signature = await args.connection.sendRawTransaction(signed.serialize(), { skipPreflight: true })
      } catch (e) {
        if (/blockhash not found|block height exceeded/i.test(e instanceof Error ? e.message : String(e)) && attempt < 3) continue
        throw e
      }
      args.onStatus(`Claim sent for ${row.coin.symbol} ${signature}. Waiting confirmation...`)
      await confirmSignature(args.connection, signature, latest.lastValidBlockHeight)
    }
    if (!signature) throw new Error(`Claim for ${row.coin.symbol} could not broadcast after 3 tries. Nothing was claimed, the fee is still waiting. Tap Claim all again.`)
    results.push({ coin: row.coin, lamports: row.claimableLamports, signature })
  }
  return results
}
