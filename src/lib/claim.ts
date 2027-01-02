import BN from 'bn.js'
import { DynamicBondingCurveClient } from '@meteora-ag/dynamic-bonding-curve-sdk'
import {
  OnlinePumpSdk, PUMP_SDK, bondingCurvePda, feeSharingConfigPda,
  hasCoinCreatorMigratedToSharingConfig,
} from '@pump-fun/pump-sdk'
import {
  ComputeBudgetProgram, Connection, LAMPORTS_PER_SOL, PublicKey, Transaction,
} from '@solana/web3.js'
import type { WalletContextState } from '@solana/wallet-adapter-react'
import type { Route } from './types'
import { confirmSignature, humanizeRpcError } from './rpc.ts'
import { findMeteoraPool } from './meteoraPool.ts'

const NATIVE_MINT = new PublicKey('So11111111111111111111111111111111111111112')

export type ClaimRouteChoice = 'auto' | Route

export interface ShareholderInfo { address: string; shareBps: number }

export interface ClaimableInfo {
  route: Route
  mint: string
  /** Pool address for Meteora, bonding curve address for pump.fun. */
  sourceAccount: string
  creator: string
  /** Total creator fee waiting, in lamports. For fee sharing this is the
   * whole vault amount before it is split between shareholders. */
  claimableLamports: BN
  /** Estimated lamports that land in the connected wallet. */
  yourLamports: BN
  /** Extra base-token fee units waiting (Meteora only), raw smallest units. */
  claimableBaseUnits: BN
  shareholders: ShareholderInfo[] | null
  canClaim: boolean
  claimBlockedReason: string | null
  detail: string
}

export interface LaunchRecord {
  mint: string
  route: Route
  name: string
  symbol: string
  wallet: string
  deployedAt: number
}

const LAUNCHES_KEY = 'noxara-launches-v1'

export function loadLaunchRecords(storage: Pick<Storage, 'getItem'> | null): LaunchRecord[] {
  if (!storage) return []
  try {
    const raw = storage.getItem(LAUNCHES_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((r): r is LaunchRecord =>
      r && typeof r.mint === 'string' && (r.route === 'meteora' || r.route === 'pump')
      && typeof r.wallet === 'string' && typeof r.deployedAt === 'number'
      // Never show seeded example tokens, the list starts empty for real users.
      && r.symbol !== 'EXMP')
  } catch { return [] }
}

export function saveLaunchRecord(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null,
  record: LaunchRecord,
): LaunchRecord[] {
  const existing = loadLaunchRecords(storage).filter(r => r.mint !== record.mint)
  const next = [record, ...existing].slice(0, 50)
  try { storage?.setItem(LAUNCHES_KEY, JSON.stringify(next)) } catch { /* private mode */ }
  return next
}

export function lamportsToSol(lamports: BN): string {
  const negative = lamports.isNeg()
  const abs = lamports.abs()
  const whole = abs.div(new BN(LAMPORTS_PER_SOL)).toString()
  const frac = abs.mod(new BN(LAMPORTS_PER_SOL)).toString().padStart(9, '0').replace(/0+$/, '')
  return `${negative ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`
}

export function shareOf(total: BN, shareBps: number): BN {
  return total.mul(new BN(shareBps)).div(new BN(10_000))
}

export function humanizeClaimError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/user rejected|rejected the request|denied/i.test(message)) {
    return 'Wallet signature was rejected. No claim transaction was sent.'
  }
  if (/insufficient|Attempt to debit an account but found no record/i.test(message)) {
    return 'The connected wallet does not have enough SOL to pay the claim transaction fee. Top up a little SOL for gas, then try again.'
  }
  if (/blockhash not found|block height exceeded/i.test(message)) {
    return 'The transaction expired before it landed. Check claimable again, then claim once more.'
  }
  if (/403|forbidden|429|rate limit|too many requests|failed to fetch|network|timeout|paid plan|personal token|simulation|jsonrpc|Program log:/i.test(message)) {
    return humanizeRpcError(error)
  }
  return message
}

function parseMint(value: string): PublicKey {
  const trimmed = value.trim()
  if (!trimmed) throw new Error('Paste the token contract address (mint) first, or pick one of your launches below.')
  try { return new PublicKey(trimmed) } catch {
    throw new Error('That is not a valid Solana contract address. Paste the full token CA, not a wallet address or a pair address.')
  }
}

async function checkMeteora(
  connection: Connection, mint: PublicKey, wallet: PublicKey,
): Promise<ClaimableInfo | null> {
  const client = new DynamicBondingCurveClient(connection, 'confirmed')
  const pool = await findMeteoraPool(client, mint)
  if (!pool) return null
  const rawPool = pool.account as unknown as {
    creator?: PublicKey; config?: PublicKey
    poolState?: { creator: PublicKey; config: PublicKey }
  }
  const virtualPool = rawPool.poolState ?? rawPool as { creator: PublicKey; config: PublicKey }
  const [metrics, config] = await Promise.all([
    client.state.getPoolFeeMetrics(pool.publicKey),
    client.state.getPoolConfig(virtualPool.config),
  ])
  const quoteMint = (config as unknown as { quoteMint?: PublicKey } | null)?.quoteMint
  if (quoteMint && !quoteMint.equals(NATIVE_MINT)) {
    throw new Error('This Meteora pool is quoted in a token other than SOL, so Noxara cannot show a SOL claimable amount for it. Noxara launches are SOL paired.')
  }
  const claimable = metrics.current.creatorQuoteFee
  const isCreator = virtualPool.creator.equals(wallet)
  let blocked: string | null = null
  if (!isCreator) {
    blocked = `Connected wallet is not this pool creator. Creator is ${virtualPool.creator.toBase58()}. Connect that wallet to claim.`
  } else if (claimable.isZero() && metrics.current.creatorBaseFee.isZero()) {
    blocked = 'No creator fee is waiting in this pool yet. Fees appear here after trades happen.'
  }
  return {
    route: 'meteora',
    mint: mint.toBase58(),
    sourceAccount: pool.publicKey.toBase58(),
    creator: virtualPool.creator.toBase58(),
    claimableLamports: claimable,
    yourLamports: isCreator ? claimable : new BN(0),
    claimableBaseUnits: metrics.current.creatorBaseFee,
    shareholders: null,
    canClaim: blocked === null,
    claimBlockedReason: blocked,
    detail: 'Meteora DBC pool creator trading fee. This is the creator share only, the Noxara platform partner fee stays separate.',
  }
}

async function checkPump(
  connection: Connection, mint: PublicKey, wallet: PublicKey,
): Promise<ClaimableInfo | null> {
  const curveAddress = bondingCurvePda(mint)
  const accountInfo = await connection.getAccountInfo(curveAddress, 'confirmed')
  if (!accountInfo) return null
  const curve = PUMP_SDK.decodeBondingCurveNullable(accountInfo as never)
  if (!curve) return null
  const quoteMint = curve.quoteMint
  if (quoteMint && !quoteMint.equals(PublicKey.default) && !quoteMint.equals(NATIVE_MINT)) {
    throw new Error('This pump.fun coin is quoted in a token other than SOL, so Noxara cannot show a SOL claimable amount for it. Noxara launches are SOL paired.')
  }
  const online = new OnlinePumpSdk(connection)
  const sharing = hasCoinCreatorMigratedToSharingConfig({ mint, creator: curve.creator })

  if (sharing) {
    const configAddress = feeSharingConfigPda(mint)
    const [configInfo, minimum] = await Promise.all([
      connection.getAccountInfo(configAddress, 'confirmed'),
      // No simulation signer: passing the connected wallet makes the SDK
      // view return zero distributable fees. Its default funded signer works.
      online.getMinimumDistributableFee(mint),
    ])
    if (!configInfo) throw new Error('Fee sharing is set on this coin but its sharing config account was not found on chain. Try checking again.')
    const config = PUMP_SDK.decodeSharingConfig(configInfo as never)
    const shareholders = config.shareholders.map(s => ({
      address: s.address.toBase58(), shareBps: s.shareBps,
    }))
    const mine = shareholders.find(s => s.address === wallet.toBase58())
    const claimable = minimum.distributableFees
    let blocked: string | null = null
    if (claimable.isZero()) {
      blocked = 'No creator fee is waiting in the pump.fun fee vault yet. Fees appear here after trades happen.'
    } else if (!minimum.canDistribute) {
      blocked = `Waiting fee is below the pump.fun minimum to distribute (${lamportsToSol(minimum.minimumRequired)} SOL). It stays in the vault until more fee accrues.`
    }
    return {
      route: 'pump',
      mint: mint.toBase58(),
      sourceAccount: curveAddress.toBase58(),
      creator: curve.creator.toBase58(),
      claimableLamports: claimable,
      yourLamports: mine ? shareOf(claimable, mine.shareBps) : new BN(0),
      claimableBaseUnits: new BN(0),
      shareholders,
      canClaim: blocked === null,
      claimBlockedReason: blocked,
      detail: mine
        ? 'pump.fun fee sharing vault. Claiming distributes the whole waiting amount to every registered shareholder by their share, including your share to this wallet.'
        : 'pump.fun fee sharing vault. This wallet is not a registered shareholder, so claiming distributes the waiting amount to the registered shareholders and nothing lands in this wallet.',
    }
  }

  const vaultBalance = await online.getCreatorVaultBalanceBothPrograms(curve.creator)
  const claimable = vaultBalance.add(curve.creatorFee ?? new BN(0))
  const isCreator = curve.creator.equals(wallet)
  let blocked: string | null = null
  if (!isCreator) {
    blocked = `Connected wallet is not this coin creator. Creator is ${curve.creator.toBase58()}. Connect that wallet to claim.`
  } else if (claimable.isZero()) {
    blocked = 'No creator fee is waiting in the pump.fun fee vault yet. Fees appear here after trades happen.'
  }
  return {
    route: 'pump',
    mint: mint.toBase58(),
    sourceAccount: curveAddress.toBase58(),
    creator: curve.creator.toBase58(),
    claimableLamports: claimable,
    yourLamports: isCreator ? claimable : new BN(0),
    claimableBaseUnits: new BN(0),
    shareholders: null,
    canClaim: blocked === null,
    claimBlockedReason: blocked,
    detail: 'pump.fun creator fee vault for this creator wallet, across coins by the same creator. Claiming collects the waiting SOL into the connected creator wallet.',
  }
}

export async function checkClaimable(
  connection: Connection,
  mintValue: string,
  wallet: PublicKey,
  choice: ClaimRouteChoice = 'auto',
): Promise<ClaimableInfo> {
  const mint = parseMint(mintValue)
  const wantMeteora = choice === 'auto' || choice === 'meteora'
  const wantPump = choice === 'auto' || choice === 'pump'
  const settled = await Promise.allSettled([
    wantMeteora ? checkMeteora(connection, mint, wallet) : Promise.resolve(null),
    wantPump ? checkPump(connection, mint, wallet) : Promise.resolve(null),
  ])
  const meteora = settled[0].status === 'fulfilled' ? settled[0].value : null
  const pump = settled[1].status === 'fulfilled' ? settled[1].value : null
  if (!meteora && !pump) {
    const meaningful = settled
      .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      .map(r => r.reason)
      .find(reason => !/not found|No .*pool|no pump\.fun bonding curve/i.test(String(reason?.message ?? reason)))
    if (meaningful) throw meaningful
  }
  if (meteora && pump) {
    throw new Error('This mint was found on both Meteora DBC and pump.fun. Pick the route you launched with, then check again.')
  }
  const found = meteora ?? pump
  if (!found) {
    throw new Error(choice === 'auto'
      ? 'No Meteora DBC pool and no pump.fun bonding curve was found for that CA. Check the mint address, and that the deploy transaction confirmed.'
      : `No ${choice === 'meteora' ? 'Meteora DBC pool' : 'pump.fun bonding curve'} was found for that CA. Check the mint address and the route, and that the deploy transaction confirmed.`)
  }
  return found
}

export async function buildClaimTransaction(
  connection: Connection,
  info: ClaimableInfo,
  wallet: PublicKey,
): Promise<Transaction> {
  const mint = new PublicKey(info.mint)
  if (info.route === 'meteora') {
    const client = new DynamicBondingCurveClient(connection, 'confirmed')
    return client.creator.claimCreatorTradingFeeToReceiver({
      creator: wallet,
      payer: wallet,
      pool: new PublicKey(info.sourceAccount),
      maxBaseAmount: info.claimableBaseUnits,
      maxQuoteAmount: info.claimableLamports,
      receiver: wallet,
    })
  }
  const online = new OnlinePumpSdk(connection)
  const instructions = [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 })]
  if (info.shareholders) {
    const result = await online.buildDistributeCreatorFeesInstructions(mint, { payer: wallet })
    instructions.push(...result.instructions)
  } else {
    const curveInfo = await connection.getAccountInfo(bondingCurvePda(mint), 'confirmed')
    const curve = curveInfo ? PUMP_SDK.decodeBondingCurveNullable(curveInfo as never) : null
    if (curve && curve.creatorFee && !curve.creatorFee.isZero()) {
      instructions.push(await PUMP_SDK.sweepCreatorFeeInstruction({
        payer: wallet, mint, creator: curve.creator, quoteMint: NATIVE_MINT,
      }))
    }
    instructions.push(...await online.collectCoinCreatorFeeInstructions(wallet, wallet))
  }
  return new Transaction().add(...instructions)
}

export interface ClaimArgs {
  connection: Connection
  wallet: WalletContextState
  mintValue: string
  choice?: ClaimRouteChoice
  onStatus: (message: string) => void
}

/** Re-checks on chain, builds the official SDK claim transaction, simulates
 * it, and only then asks the connected wallet to sign and send. */
export async function claimCreatorFee(args: ClaimArgs): Promise<string> {
  const wallet = args.wallet.publicKey
  if (!wallet || !args.wallet.signTransaction) throw new Error('Connect the deployer wallet first.')
  args.onStatus('Checking claimable fee on chain...')
  const info = await checkClaimable(args.connection, args.mintValue, wallet, args.choice ?? 'auto')
  if (!info.canClaim) throw new Error(info.claimBlockedReason ?? 'Nothing to claim right now.')
  const gasBalance = await args.connection.getBalance(wallet, 'confirmed').catch(() => null)
  if (gasBalance !== null && gasBalance < 10_000) {
    throw new Error(`Claimable fee is ${lamportsToSol(info.claimableLamports)} SOL, but this wallet holds almost no SOL to pay the claim transaction gas, and the waiting fee cannot pay its own gas. Send a little SOL to this wallet first, then claim.`)
  }
  args.onStatus(`Claimable ${lamportsToSol(info.claimableLamports)} SOL on ${info.route === 'meteora' ? 'Meteora DBC' : 'pump.fun'}. Building claim transaction...`)
  // Same dead blockhash guard as platform claim: rebuild and re-sign
  // instead of dying after wallet approval.
  let signature: string | null = null
  for (let attempt = 1; attempt <= 3 && !signature; attempt++) {
    const tx = await buildClaimTransaction(args.connection, info, wallet)
    const latest = await args.connection.getLatestBlockhash('confirmed')
    tx.feePayer = wallet
    tx.recentBlockhash = latest.blockhash
    const size = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length
    if (size > 1232) throw new Error('Claim transaction is too large to send in one piece. Nothing was sent.')
    const sim = await args.connection.simulateTransaction(tx)
    if (sim.value.err) {
      if (sim.value.err === 'BlockhashNotFound' && attempt < 3) continue
      throw new Error('Claim simulation did not pass, so nothing was sent. Check claimable again, keep a little SOL for gas, then claim once more.')
    }
    args.onStatus(attempt === 1
      ? 'Simulation clean. Waiting for wallet signature...'
      : 'Blockhash expired before broadcast, nothing was sent. Rebuilt claim, please approve again in your wallet...')
    const signed = await args.wallet.signTransaction(tx)
    try {
      signature = await args.connection.sendRawTransaction(signed.serialize(), { skipPreflight: true })
    } catch (e) {
      if (/blockhash not found|block height exceeded/i.test(e instanceof Error ? e.message : String(e)) && attempt < 3) continue
      throw e
    }
    args.onStatus(`Claim sent ${signature}. Waiting confirmation...`)
    await confirmSignature(args.connection, signature, latest.lastValidBlockHeight)
  }
  if (!signature) throw new Error('Claim could not broadcast after 3 tries. Nothing was claimed, the fee is still waiting. Tap Claim fee again.')
  return `Claim confirmed.\nRoute: ${info.route === 'meteora' ? 'Meteora DBC' : 'pump.fun'}\nMint: ${info.mint}\nClaimable checked before claim: ${lamportsToSol(info.claimableLamports)} SOL\nSignature: ${signature}`
}
