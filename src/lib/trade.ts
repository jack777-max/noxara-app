import BN from 'bn.js'
import { DynamicBondingCurveClient } from '@meteora-ag/dynamic-bonding-curve-sdk'
import {
  OnlinePumpSdk, PUMP_SDK, bondingCurvePda,
  getBuyTokenAmountFromSolAmount, getSellSolAmountFromTokenAmount,
} from '@pump-fun/pump-sdk'
import {
  ComputeBudgetProgram, Connection, LAMPORTS_PER_SOL, PublicKey, SystemProgram,
  Transaction, TransactionInstruction, VersionedTransaction,
} from '@solana/web3.js'
import type { WalletContextState } from '@solana/wallet-adapter-react'
import type { Route } from './types.ts'
import { lamportsToSol } from './claim.ts'
import { confirmSignature } from './rpc.ts'
import { findMeteoraPool } from './meteoraPool.ts'

const NATIVE_MINT = new PublicKey('So11111111111111111111111111111111111111112')
const TOKEN_PROGRAM = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const ATA_PROGRAM = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')

function createAtaIdempotent(owner: PublicKey, mint: PublicKey): TransactionInstruction {
  const [ata] = PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN_PROGRAM.toBuffer(), mint.toBuffer()], ATA_PROGRAM,
  )
  return new TransactionInstruction({
    programId: ATA_PROGRAM,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  })
}

export type TradeSide = 'buy' | 'sell'
export type TradeCurrency = 'SOL' | 'USDC'
export const USDC_MINT = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
const JUPITER = 'https://lite-api.jup.ag/swap/v1'

export interface TradeQuote {
  route: Route | 'jupiter'
  currency: TradeCurrency
  side: TradeSide
  mint: string
  /** Raw input units: lamports for buy, token smallest units for sell. */
  amountIn: BN
  /** Raw expected output units before slippage. */
  amountOut: BN
  /** Raw minimum output after the chosen slippage. */
  minimumAmountOut: BN
  tokenDecimals: number
  slippagePct: number
  detail: string
}

export function parseDecimalToUnits(value: string, decimals: number): BN {
  const trimmed = value.trim().replace(',', '.')
  if (!/^\d+(\.\d+)?$/.test(trimmed)) throw new Error('Amount must be a positive number.')
  const [whole, frac = ''] = trimmed.split('.')
  if (frac.length > decimals) throw new Error(`Amount has too many decimal places, max ${decimals}.`)
  const units = new BN(whole).mul(new BN(10).pow(new BN(decimals)))
    .add(new BN(frac.padEnd(decimals, '0') || '0'))
  if (units.isZero()) throw new Error('Amount must be more than zero.')
  return units
}

export function unitsToDecimal(units: BN, decimals: number): string {
  const base = new BN(10).pow(new BN(decimals))
  const whole = units.div(base).toString()
  const frac = units.mod(base).toString().padStart(decimals, '0').replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : whole
}

function applySlippage(amountOut: BN, slippagePct: number): BN {
  const bps = Math.round(slippagePct * 100)
  return amountOut.mul(new BN(10_000 - bps)).div(new BN(10_000))
}

function parseMint(value: string): PublicKey {
  const trimmed = value.trim()
  if (!trimmed) throw new Error('Paste the token contract address (mint) first.')
  try { return new PublicKey(trimmed) } catch {
    throw new Error('That is not a valid Solana contract address. Paste the full token CA.')
  }
}

async function mintInfo(connection: Connection, mint: PublicKey) {
  const info = await connection.getParsedAccountInfo(mint, 'confirmed')
  if (!info.value) throw new Error('Token mint account not found on chain. Check the CA.')
  const parsed = (info.value.data as { parsed?: { info?: { decimals?: number; supply?: string } } }).parsed
  return {
    tokenProgram: info.value.owner,
    decimals: parsed?.info?.decimals ?? 6,
    supply: parsed?.info?.supply ? new BN(parsed.info.supply) : null,
  }
}

async function quotePump(
  connection: Connection, mint: PublicKey, side: TradeSide,
  amountText: string, slippagePct: number,
): Promise<TradeQuote | null> {
  const curveInfo = await connection.getAccountInfo(bondingCurvePda(mint), 'confirmed')
  if (!curveInfo) return null
  const curve = PUMP_SDK.decodeBondingCurveNullable(curveInfo as never)
  if (!curve) return null
  if (curve.quoteMint && !curve.quoteMint.equals(PublicKey.default) && !curve.quoteMint.equals(NATIVE_MINT)) {
    throw new Error('This pump.fun coin is quoted in a token other than SOL, so Noxara cannot trade it in SOL.')
  }
  if (curve.complete) {
    throw new Error('This pump.fun coin already graduated off the bonding curve. Trade it on PumpSwap or another DEX, Noxara curve trading is for pre-graduation coins.')
  }
  const online = new OnlinePumpSdk(connection)
  const [global, feeConfig, mintData] = await Promise.all([
    online.fetchGlobal(), online.fetchFeeConfig(), mintInfo(connection, mint),
  ])
  const mintSupply = mintData.supply ?? curve.tokenTotalSupply
  if (side === 'buy') {
    const amountIn = parseDecimalToUnits(amountText, 9)
    const amountOut = getBuyTokenAmountFromSolAmount({
      global, feeConfig, mintSupply, bondingCurve: curve,
      amount: amountIn, quoteMint: NATIVE_MINT,
    })
    if (amountOut.isZero()) throw new Error('Buy amount is too small to receive any token.')
    return {
      route: 'pump', currency: 'SOL', side, mint: mint.toBase58(), amountIn, amountOut,
      minimumAmountOut: applySlippage(amountOut, slippagePct),
      tokenDecimals: mintData.decimals, slippagePct,
      detail: 'pump.fun bonding curve. Quote includes pump.fun trading and creator fees.',
    }
  }
  const amountIn = parseDecimalToUnits(amountText, mintData.decimals)
  const amountOut = getSellSolAmountFromTokenAmount({
    global, feeConfig, mintSupply, bondingCurve: curve, amount: amountIn,
  })
  if (amountOut.isZero()) throw new Error('Sell amount is too small to receive any SOL.')
  return {
    route: 'pump', currency: 'SOL', side, mint: mint.toBase58(), amountIn, amountOut,
    minimumAmountOut: applySlippage(amountOut, slippagePct),
    tokenDecimals: mintData.decimals, slippagePct,
    detail: 'pump.fun bonding curve. Quote includes pump.fun trading and creator fees.',
  }
}

async function quoteMeteora(
  connection: Connection, mint: PublicKey, side: TradeSide,
  amountText: string, slippagePct: number,
): Promise<TradeQuote | null> {
  const client = new DynamicBondingCurveClient(connection, 'confirmed')
  const pool = await findMeteoraPool(client, mint)
  if (!pool) return null
  const rawPool = pool.account as unknown as {
    poolState?: { config: PublicKey }
    config?: PublicKey
  }
  const configAddress = rawPool.poolState?.config ?? rawPool.config
  if (!configAddress) throw new Error('Meteora pool config could not be read. Try again.')
  const [config, mintData] = await Promise.all([
    client.state.getPoolConfig(configAddress), mintInfo(connection, mint),
  ])
  if (!config) throw new Error('Meteora pool config could not be read. Try again.')
  const quoteMint = (config as unknown as { quoteMint?: PublicKey }).quoteMint
  if (quoteMint && !quoteMint.equals(NATIVE_MINT)) {
    throw new Error('This Meteora pool is quoted in a token other than SOL, so Noxara cannot trade it in SOL.')
  }
  const activationType = (config as unknown as { activationType?: number }).activationType ?? 0
  const currentPoint = activationType === 1
    ? new BN(Math.floor(Date.now() / 1000))
    : new BN(await connection.getSlot('confirmed'))
  const amountIn = side === 'buy'
    ? parseDecimalToUnits(amountText, 9)
    : parseDecimalToUnits(amountText, mintData.decimals)
  let quote
  try {
    quote = client.pool.swapQuote({
    virtualPool: pool.account as never,
    config,
    swapBaseForQuote: side === 'sell',
    amountIn,
    slippageBps: Math.round(slippagePct * 100),
    hasReferral: false,
    eligibleForFirstSwapWithMinFee: false,
      currentPoint,
    })
  } catch (error) {
    if (/liquidity.*insufficient|insufficient.*liquidity/i.test(error instanceof Error ? error.message : String(error))) {
      if (side === 'sell') {
        // Tell the seller how much can actually leave the pool right now,
        // instead of a dead end. Binary search the largest sell the curve
        // still quotes, the pool SOL reserve is the hard ceiling.
        let lo = new BN(0)
        let hi = amountIn
        for (let i = 0; i < 24; i++) {
          const mid = lo.add(hi).div(new BN(2))
          if (mid.isZero() || mid.eq(lo)) break
          try {
            const trial = client.pool.swapQuote({
              virtualPool: pool.account as never, config,
              swapBaseForQuote: true, amountIn: mid,
              slippageBps: Math.round(slippagePct * 100),
              hasReferral: false, eligibleForFirstSwapWithMinFee: false,
              currentPoint,
            })
            if (trial.outputAmount.isZero()) hi = mid
            else lo = mid
          } catch { hi = mid }
        }
        const reserve = (pool.account as unknown as { poolState?: { quoteReserve?: BN } }).poolState?.quoteReserve
        const reserveText = reserve ? ` The pool only holds about ${lamportsToSol(reserve)} SOL right now.` : ''
        throw new Error(lo.isZero()
          ? `This pool does not have enough SOL liquidity yet to sell.${reserveText} Wait for buys first.`
          : `That sell is larger than this pool can pay out right now.${reserveText} The largest sell that quotes now is about ${unitsToDecimal(lo, mintData.decimals)} tokens. Sell that much or less, or wait for more buys.`)
      }
      throw new Error('This pool does not have enough token liquidity for that buy amount. Try a smaller buy amount.')
    }
    throw error
  }
  if (quote.outputAmount.isZero()) throw new Error('Amount is too small for this pool curve.')
  return {
    route: 'meteora', currency: 'SOL', side, mint: mint.toBase58(), amountIn,
    amountOut: quote.outputAmount,
    minimumAmountOut: quote.minimumAmountOut ?? applySlippage(quote.outputAmount, slippagePct),
    tokenDecimals: mintData.decimals, slippagePct,
    detail: 'Meteora DBC pool. Quote includes the pool trading fee.',
  }
}

async function quoteJupiter(
  connection: Connection, mint: PublicKey, side: TradeSide,
  amountText: string, slippagePct: number, currency: TradeCurrency,
): Promise<TradeQuote> {
  // Jupiter is the sell-all route: a curve quote can refuse a full sell
  // when its SOL reserve is smaller than the payout, while Jupiter still
  // routes the whole amount through the same curve or other liquidity.
  // USDC trades also route through Jupiter into the SOL curve.
  const mintData = await mintInfo(connection, mint)
  const currencyMint = currency === 'USDC' ? USDC_MINT : NATIVE_MINT
  const amountIn = side === 'buy'
    ? parseDecimalToUnits(amountText, currency === 'USDC' ? 6 : 9)
    : parseDecimalToUnits(amountText, mintData.decimals)
  const inputMint = side === 'buy' ? currencyMint : mint
  const outputMint = side === 'buy' ? mint : currencyMint
  const url = `${JUPITER}/quote?inputMint=${inputMint.toBase58()}&outputMint=${outputMint.toBase58()}&amount=${amountIn.toString()}&slippageBps=${Math.round(slippagePct * 100)}`
  let res: Response
  try { res = await fetch(url) } catch {
    throw new Error('Quote could not reach Jupiter. Try again in a moment.')
  }
  const j = await res.json().catch(() => null) as { outAmount?: string; otherAmountThreshold?: string; routePlan?: Array<{ swapInfo?: { label?: string } }> } | null
  if (!res.ok || !j?.outAmount) {
    throw new Error(`No Jupiter route found for this token in ${currency} yet. Try again after more liquidity.`)
  }
  const hops = (j.routePlan ?? []).map(r => r.swapInfo?.label).filter(Boolean).join(' then ')
  return {
    route: 'jupiter', currency, side, mint: mint.toBase58(), amountIn,
    amountOut: new BN(j.outAmount),
    minimumAmountOut: new BN(j.otherAmountThreshold ?? j.outAmount),
    tokenDecimals: mintData.decimals, slippagePct,
    detail: `Jupiter route${hops ? ` via ${hops}` : ''}. Sell all works here even when the curve reserve alone cannot pay the full amount.`,
  }
}

/** Best sell quote wins, so a 100 percent sell is never capped by the
 *  curve reserve when Jupiter can route the whole amount. */
export function pickBestQuote(quotes: Array<TradeQuote | null>): TradeQuote | null {
  return quotes.filter((q): q is TradeQuote => !!q)
    .sort((a, b) => b.amountOut.cmp(a.amountOut))[0] ?? null
}

export async function quoteTrade(
  connection: Connection, mintValue: string, side: TradeSide,
  amountText: string, slippagePct: number, currency: TradeCurrency = 'SOL',
): Promise<TradeQuote> {
  if (!Number.isFinite(slippagePct) || slippagePct < 0 || slippagePct > 50) {
    throw new Error('Slippage must be between 0 and 50 percent.')
  }
  const mint = parseMint(mintValue)
  if (currency === 'USDC') return quoteJupiter(connection, mint, side, amountText, slippagePct, 'USDC')
  const attempts: Array<Promise<TradeQuote | null>> = [
    quoteMeteora(connection, mint, side, amountText, slippagePct),
    quotePump(connection, mint, side, amountText, slippagePct),
  ]
  if (side === 'sell') attempts.push(quoteJupiter(connection, mint, side, amountText, slippagePct, 'SOL'))
  const settled = await Promise.allSettled(attempts)
  const quotes = settled.map(r => r.status === 'fulfilled' ? r.value : null)
  const [meteora, pump] = quotes
  if (meteora && pump) {
    throw new Error('This mint was found on both Meteora DBC and pump.fun, so Noxara will not guess the venue.')
  }
  const quote = pickBestQuote(quotes)
  if (!quote) {
    const meaningful = settled
      .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      .map(r => r.reason)
      .find(reason => !/not found|No .*pool|no pump\.fun bonding curve|No Jupiter route/i.test(String(reason?.message ?? reason)))
    if (meaningful) throw meaningful
    throw new Error('No Meteora DBC pool, pump.fun bonding curve, or Jupiter route was found for that CA. Check the mint address.')
  }
  return quote
}

export async function buildTradeTransaction(
  connection: Connection, quote: TradeQuote, wallet: PublicKey,
): Promise<Transaction> {
  const mint = new PublicKey(quote.mint)
  if (quote.route === 'meteora') {
    const client = new DynamicBondingCurveClient(connection, 'confirmed')
    const pool = await findMeteoraPool(client, mint)
    if (!pool) throw new Error('Meteora pool disappeared. Quote again.')
    const swapTx = await client.pool.swap({
      owner: wallet,
      pool: pool.publicKey,
      amountIn: quote.amountIn,
      minimumAmountOut: quote.minimumAmountOut,
      swapBaseForQuote: quote.side === 'sell',
      referralTokenAccount: null,
    })
    if (quote.side === 'sell') {
      // SDK sell swap expects the WSOL output account to exist and closes it
      // after, but does not create it. Without this a first-time seller
      // fails simulation with AccountNotInitialized (3012).
      swapTx.instructions.unshift(createAtaIdempotent(wallet, NATIVE_MINT))
    }
    return swapTx
  }
  const online = new OnlinePumpSdk(connection)
  const [global, mintData] = await Promise.all([online.fetchGlobal(), mintInfo(connection, mint)])
  const instructions = [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 })]
  if (quote.side === 'buy') {
    const state = await online.fetchBuyState(mint, wallet, mintData.tokenProgram)
    instructions.push(...await PUMP_SDK.buyInstructions({
      global,
      bondingCurveAccountInfo: state.bondingCurveAccountInfo,
      bondingCurve: state.bondingCurve,
      associatedUserAccountInfo: state.associatedUserAccountInfo,
      mint, user: wallet,
      // Exact-token buy: minimum tokens out, hard cap of the SOL budget in.
      amount: quote.minimumAmountOut,
      solAmount: quote.amountIn,
      slippage: 0,
      tokenProgram: mintData.tokenProgram,
    }))
  } else {
    const state = await online.fetchSellState(mint, wallet, mintData.tokenProgram)
      .catch((e: Error) => {
        if (/associated token account not found/i.test(e.message)) {
          throw new Error('Connected wallet does not hold this token yet, so there is nothing to sell.')
        }
        throw e
      })
    instructions.push(...await PUMP_SDK.sellInstructions({
      global,
      bondingCurveAccountInfo: state.bondingCurveAccountInfo,
      bondingCurve: state.bondingCurve,
      mint, user: wallet,
      // SDK reduces expected SOL out by the slippage percent itself.
      amount: quote.amountIn,
      solAmount: quote.amountOut,
      slippage: quote.slippagePct,
      tokenProgram: mintData.tokenProgram,
      mayhemMode: state.bondingCurve.isMayhemMode,
      cashback: state.bondingCurve.isCashbackCoin,
    }))
  }
  return new Transaction().add(...instructions)
}

export interface TradeArgs {
  connection: Connection
  wallet: WalletContextState
  mintValue: string
  side: TradeSide
  amountText: string
  slippagePct: number
  currency?: TradeCurrency
  onStatus: (message: string) => void
}

async function executeJupiter(args: TradeArgs, wallet: PublicKey, quote: TradeQuote): Promise<string> {
  const outText = quote.side === 'buy'
    ? `${unitsToDecimal(quote.amountOut, quote.tokenDecimals)} tokens`
    : quote.currency === 'USDC'
      ? `${unitsToDecimal(quote.amountOut, 6)} USDC`
      : `${lamportsToSol(quote.amountOut)} SOL`
  args.onStatus(`Quote about ${outText} via Jupiter. Building transaction...`)
  const mint = new PublicKey(quote.mint)
  const currencyMint = quote.currency === 'USDC' ? USDC_MINT : NATIVE_MINT
  const inputMint = quote.side === 'buy' ? currencyMint : mint
  const outputMint = quote.side === 'buy' ? mint : currencyMint
  const quoteRes = await fetch(`${JUPITER}/quote?inputMint=${inputMint.toBase58()}&outputMint=${outputMint.toBase58()}&amount=${quote.amountIn.toString()}&slippageBps=${Math.round(args.slippagePct * 100)}`)
  const quoteJson = await quoteRes.json().catch(() => null)
  if (!quoteRes.ok || !quoteJson?.outAmount) throw new Error('Jupiter route disappeared before signing. Nothing was sent, quote again.')
  const swapRes = await fetch(`${JUPITER}/swap`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ quoteResponse: quoteJson, userPublicKey: wallet.toBase58(), wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true }),
  })
  const swapJson = await swapRes.json().catch(() => null) as { swapTransaction?: string } | null
  if (!swapRes.ok || !swapJson?.swapTransaction) throw new Error('Jupiter could not build the swap. Nothing was sent.')
  const tx = VersionedTransaction.deserialize(Buffer.from(swapJson.swapTransaction, 'base64'))
  const size = tx.serialize().length
  if (size > 1232) throw new Error('Swap transaction is too large to send in one piece. Nothing was sent.')
  const sim = await args.connection.simulateTransaction(tx)
  if (sim.value.err) {
    throw new Error('Swap simulation did not pass, so nothing was sent. Check token and SOL balance for fees, quote again, then swap once more.')
  }
  args.onStatus('Simulation clean. Waiting for wallet signature...')
  const signed = await args.wallet.signTransaction!(tx as never)
  const signature = await args.connection.sendRawTransaction((signed as VersionedTransaction).serialize(), { skipPreflight: false })
  args.onStatus(`Swap sent ${signature}. Waiting confirmation...`)
  const latest = await args.connection.getLatestBlockhash('confirmed')
  await confirmSignature(args.connection, signature, latest.lastValidBlockHeight)
  return `${quote.side === 'buy' ? 'Buy' : 'Sell'} confirmed via Jupiter route.\nMint: ${quote.mint}\nExpected out: ${outText}\nSignature: ${signature}`
}

/** Re-quotes on chain, simulates, and only then asks the wallet to sign. */
export async function executeTrade(args: TradeArgs): Promise<string> {
  const wallet = args.wallet.publicKey
  if (!wallet || !args.wallet.signTransaction) throw new Error('Connect wallet first.')
  const gasBalance = await args.connection.getBalance(wallet, 'confirmed').catch(() => null)
  if (gasBalance !== null && gasBalance < 10_000) {
    throw new Error('This wallet holds almost no SOL to pay the trade transaction gas. Send a little SOL to this wallet first, then trade. Selling cannot pay its own gas from the sale proceeds.')
  }
  args.onStatus('Quoting on chain...')
  const quote = await quoteTrade(args.connection, args.mintValue, args.side, args.amountText, args.slippagePct, args.currency ?? 'SOL')
  if (quote.route === 'jupiter') return executeJupiter(args, wallet, quote)
  const outText = quote.side === 'buy'
    ? `${unitsToDecimal(quote.amountOut, quote.tokenDecimals)} tokens`
    : `${lamportsToSol(quote.amountOut)} SOL`
  args.onStatus(`Quote about ${outText} on ${quote.route === 'meteora' ? 'Meteora DBC' : 'pump.fun'}. Building transaction...`)
  const tx = await buildTradeTransaction(args.connection, quote, wallet)
  const latest = await args.connection.getLatestBlockhash('confirmed')
  tx.feePayer = wallet
  tx.recentBlockhash = latest.blockhash
  const size = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length
  if (size > 1232) throw new Error('Trade transaction is too large to send in one piece. Nothing was sent.')
  const sim = await args.connection.simulateTransaction(tx)
  if (sim.value.err) {
    throw new Error('Trade simulation did not pass, so nothing was sent. Quote again, check amount and wallet balance, then trade once more.')
  }
  args.onStatus('Simulation clean. Waiting for wallet signature...')
  const signed = await args.wallet.signTransaction(tx)
  const signature = await args.connection.sendRawTransaction(signed.serialize(), { skipPreflight: false })
  args.onStatus(`Trade sent ${signature}. Waiting confirmation...`)
  await confirmSignature(args.connection, signature, latest.lastValidBlockHeight)
  return `${quote.side === 'buy' ? 'Buy' : 'Sell'} confirmed on ${quote.route === 'meteora' ? 'Meteora DBC' : 'pump.fun'}.\nMint: ${quote.mint}\nExpected out: ${outText}\nSignature: ${signature}`
}

/** Percent preset amount. Reserve is kept back so a 100 percent buy still
 *  leaves SOL for transaction fees and token account rent. */
export function percentAmount(balance: number, pct: number, reserve = 0): number {
  if (!Number.isFinite(balance) || balance <= 0) return 0
  const usable = Math.max(balance - reserve, 0)
  const value = pct >= 100 ? usable : (balance * pct) / 100
  return Math.max(Math.min(value, usable), 0)
}
export function formatAmountInput(value: number): string {
  if (value <= 0) return '0'
  return value.toFixed(9).replace(/0+$/, '').replace(/\.$/, '')
}
