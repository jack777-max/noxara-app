import BN from 'bn.js'
import {
  ActivationType, BaseFeeMode, CollectFeeMode, DammV2DynamicFeeMode,
  DynamicBondingCurveClient, MigrationFeeOption, MigrationOption,
  MigratedCollectFeeMode, TokenDecimal, TokenType, buildCurveWithMarketCap,
} from '@meteora-ag/dynamic-bonding-curve-sdk'
import { OnlinePumpSdk, PUMP_SDK, getBuyTokenAmountFromSolAmount } from '@pump-fun/pump-sdk'
import {
  Connection, Keypair, LAMPORTS_PER_SOL, PublicKey,
  Transaction, type TransactionInstruction,
} from '@solana/web3.js'
import type { WalletContextState } from '@solana/wallet-adapter-react'
import { PAIR_DECIMALS, PAIR_MINTS, PLATFORM_WALLET, pairLive, type FeeSplit, type LaunchForm, type Pair } from './types.ts'
import { signerFromSeed, type MintSigner } from './mintSigner.ts'
import { confirmSignature } from './rpc.ts'

const NATIVE_MINT = new PublicKey('So11111111111111111111111111111111111111112')
const TOKEN_PROGRAM = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
export function pairOf(form:LaunchForm):Pair{ return form.pair ?? 'SOL' }
export function pairMint(form:LaunchForm){ return new PublicKey(PAIR_MINTS[pairOf(form)]) }
export function firstBuyUnits(form:LaunchForm){ return new BN(Math.floor(parseSolAmount(form.initialBuySol) * 10 ** PAIR_DECIMALS[pairOf(form)])) }

export interface DeployArgs {
  connection: Connection
  wallet: WalletContextState
  form: LaunchForm
  mint: MintSigner
  onStatus: (message: string) => void
  /** Fired as each step confirms, so the launch can be recorded even if a
   * later step (fee sharing, first buy) still needs a retry. */
  onStepConfirmed?: (label: string, signature: string) => void
}

export function parseSolAmount(value: string): number {
  const normalized = String(value ?? '').trim().replace(',', '.')
  if (!normalized) return 0
  const amount = Number(normalized)
  return Number.isFinite(amount) ? amount : NaN
}

interface PreparedTx {
  label: string
  signers: MintSigner[]
  tx?: Transaction
  // Lazy steps are built only after the previous step is confirmed on chain,
  // for example a pump.fun first buy that needs the bonding curve account
  // the create step just made.
  buildTx?: () => Promise<Transaction>
}

// Solana packet limit. A legacy transaction larger than this cannot be sent.
export const MAX_TX_BYTES = 1232

export function serializedTxSize(tx: Transaction, payer: PublicKey): number {
  const probe = new Transaction()
  probe.add(...tx.instructions)
  probe.feePayer = payer
  probe.recentBlockhash = tx.recentBlockhash || '11111111111111111111111111111111'
  try {
    return probe.serialize({ requireAllSignatures: false, verifySignatures: false }).length
  } catch (error) {
    const match = /Transaction too large: (\d+)/.exec(error instanceof Error ? error.message : '')
    if (match) return Number(match[1])
    throw error
  }
}

function optionalPublicKey(value: string | undefined, label: string) {
  if (!value?.trim()) return null
  try { return new PublicKey(value.trim()) } catch { throw new Error(`${label} is not a valid Solana public key.`) }
}

function requiredPublicKey(value: string | undefined, label: string) {
  if (!value?.trim()) throw new Error(`${label} is required because that fee bucket is above 0%. Paste the wallet address, or set the bucket to 0%.`)
  return optionalPublicKey(value, label)!
}

function validate(args: DeployArgs) {
  const { wallet, form } = args
  if (!wallet.publicKey || !wallet.signTransaction) throw new Error('Connect a Solana wallet first.')
  if (!form.name.trim() || !form.symbol.trim()) throw new Error('Token name and ticker are required.')
  if (form.name.trim().length > 32) throw new Error('Token name is too long. Keep it at 32 characters or less so the deploy transaction fits.')
  if (form.symbol.trim().length > 10) throw new Error('Ticker is too long. Keep it at 10 characters or less.')
  if (!form.metadataUri.trim()) throw new Error('Choose a logo image first so metadata can be created, or paste a metadata URI in Advanced.')
  const buy = parseSolAmount(form.initialBuySol)
  if (!Number.isFinite(buy) || buy < 0) throw new Error(`First buy ${pairOf(form)} must be zero or more. Example: 0.5 or 1,2.`)
  const total = form.split.creator + form.split.buybackBurn + form.split.holderRewards + form.split.treasury + form.split.team
  if (total !== 100) throw new Error(`Fee split must total 100%. Current total is ${total}%.`)
  if (form.split.treasury > 0) requiredPublicKey(form.treasuryWallet, 'Treasury wallet')
  if (form.split.team > 0) requiredPublicKey(form.teamWallet, 'Team wallet')
  for (const [label, value] of [['Website', form.website], ['X / Twitter', form.twitter], ['Telegram', form.telegram]] as const) {
    if (value.trim() && !/^https?:\/\//i.test(value.trim())) {
      throw new Error(`${label} must start with https:// or be left empty.`)
    }
  }
  if (form.route === 'meteora' && form.split.creator < 100) {
    // Meteora creator fee claims to the pool creator wallet only. The
    // autopilot buckets have no on-chain executor on this route yet, so a
    // split deploy here would silently pay 100% to creator. Fail closed.
    throw new Error('Meteora deploy pays creator fee to the creator wallet only today, the Fee Autopilot split executor is not live on this route yet. Set Creator to 100% for Meteora, or use pump.fun where treasury and team shares are set on chain.')
  }
  if (!pairLive(form.route, pairOf(form))) throw new Error('pump.fun does not support a USDT pair yet, its quote list admits SOL and USDC only. Pick USDC or SOL on pump.fun, or launch the USDT pair on Meteora DBC.')
  return wallet.publicKey
}

export function meteoraCurveConfig(pair:Pair='SOL') {
  return buildCurveWithMarketCap({
    token: {
      tokenType: TokenType.SPLToken,
      tokenBaseDecimal: TokenDecimal.SIX,
      tokenQuoteDecimal: PAIR_DECIMALS[pair],
      // CreatorUpdateAuthority. Numeric because this enum is not exported by SDK 2.0.0 root.
      tokenAuthorityOption: 0 as never,
      totalTokenSupply: 1_000_000_000,
      leftover: 0,
    },
    fee: {
      baseFeeParams: {
        baseFeeMode: BaseFeeMode.FeeSchedulerLinear,
        feeSchedulerParam: { startingFeeBps: 300, endingFeeBps: 300, numberOfPeriod: 0, totalDuration: 0 },
      },
      dynamicFeeEnabled: false,
      collectFeeMode: CollectFeeMode.QuoteToken,
      // Meteora protocol keeps 20% of 3% = 0.6%. Remaining fee is 2.4%.
      // Creator 87% of remaining = 2.088% of volume. Partner 13% = 0.312%.
      creatorTradingFeePercentage: 87,
      poolCreationFee: 0,
      enableFirstSwapWithMinFee: false,
    },
    migration: {
      migrationOption: MigrationOption.MET_DAMM_V2,
      migrationFeeOption: MigrationFeeOption.Customizable,
      migrationFee: { feePercentage: 0, creatorFeePercentage: 0 },
      migratedPoolFee: {
        collectFeeMode: MigratedCollectFeeMode.QuoteToken,
        dynamicFee: DammV2DynamicFeeMode.Disabled,
        poolFeeBps: 300,
        compoundingFeeBps: 0,
      },
    },
    liquidityDistribution: {
      partnerLiquidityPercentage: 0,
      partnerPermanentLockedLiquidityPercentage: 4,
      creatorLiquidityPercentage: 0,
      creatorPermanentLockedLiquidityPercentage: 96,
    },
    lockedVesting: {
      totalLockedVestingAmount: 0, numberOfVestingPeriod: 0, cliffUnlockAmount: 0,
      totalVestingDuration: 0, cliffDurationFromMigrationTime: 0,
    },
    activationType: ActivationType.Slot,
    initialMarketCap: pair==='SOL'?30:1800,
    migrationMarketCap: pair==='SOL'?500:30000,
  })
}

async function buildMeteora(args: DeployArgs, payer: PublicKey): Promise<PreparedTx[]> {
  const { connection, form, mint } = args
  const client = new DynamicBondingCurveClient(connection, 'confirmed')
  const buySol = parseSolAmount(form.initialBuySol)
  const firstBuyParam = buySol > 0 ? {
    buyer: payer,
    buyAmount: firstBuyUnits(form),
    minimumAmountOut: new BN(1),
    referralTokenAccount: null,
  } : undefined
  const existingConfig = pairOf(form)==='SOL' ? optionalPublicKey(import.meta.env?.VITE_METEORA_DBC_CONFIG, 'VITE_METEORA_DBC_CONFIG') : null

  if (existingConfig) {
    const tx = await client.creator.createPoolWithFirstBuy({
      createPoolParam: {
        name: form.name.trim(), symbol: form.symbol.trim().toUpperCase(), uri: form.metadataUri.trim(),
        payer, poolCreator: payer, config: existingConfig, baseMint: mint.publicKey,
      },
      firstBuyParam,
    })
    return [{ label: 'Meteora create pool', tx, signers: [mint] }]
  }

  const configKeypair = Keypair.generate()
  const buildPoolTx = async () => {
    const tx = await client.creator.createPoolWithFirstBuy({
      createPoolParam: {
        name: form.name.trim(), symbol: form.symbol.trim().toUpperCase(), uri: form.metadataUri.trim(),
        payer, poolCreator: payer, config: configKeypair.publicKey, baseMint: mint.publicKey,
      },
      firstBuyParam,
    })
    return tx
  }
  const feeClaimer = optionalPublicKey(import.meta.env?.VITE_NOXARA_FEE_CLAIMER, 'VITE_NOXARA_FEE_CLAIMER') || new PublicKey(PLATFORM_WALLET)
  const curveConfig = meteoraCurveConfig(pairOf(form))
  const { createConfigTx, createPoolWithFirstBuyTx } = await client.partner.createConfigAndPoolWithFirstBuy({
    payer,
    config: configKeypair.publicKey,
    feeClaimer,
    leftoverReceiver: payer,
    quoteMint: pairMint(form),
    ...curveConfig,
    preCreatePoolParam: {
      baseMint: mint.publicKey, name: form.name.trim(), symbol: form.symbol.trim().toUpperCase(),
      uri: form.metadataUri.trim(), poolCreator: payer,
    },
    firstBuyParam,
  })
  void createPoolWithFirstBuyTx
  return [
    { label: 'Meteora create Noxara config', tx: createConfigTx, signers: [signerFromSeed(configKeypair.publicKey.toBase58(), configKeypair.secretKey.slice(0, 32))] },
    // Built lazily after the config step confirms, so its simulation in the
    // deploy flow is a real clean simulation, not a guess against a config
    // account that does not exist yet.
    { label: 'Meteora create pool', buildTx: buildPoolTx, signers: [mint] },
  ]
}

/** pump.fun fee sharing shareholders for a Noxara deploy, in basis points
 * of the creator fee. The platform wallet takes 1000 bps (10% of the
 * creator fee, 0.03% of volume); the deployer Fee Autopilot buckets share
 * the remaining 9000 bps in their chosen proportions, so creator 100%
 * keeps 9000 bps (0.27% of volume) and treasury or team buckets come out
 * of that same deployer portion. */
export function pumpFeeShareholders(args: {
  split: FeeSplit
  payer: PublicKey
  treasuryWallet?: PublicKey | null
  teamWallet?: PublicKey | null
  vault?: PublicKey | null
  unsupported?: number
}): Array<{ address: PublicKey; shareBps: number }> {
  const unsupported = args.unsupported ?? (args.split.buybackBurn + args.split.holderRewards)
  const shareholders = [
    { address: new PublicKey(PLATFORM_WALLET), shareBps: 1000 },
    { address: args.payer, shareBps: args.split.creator * 90 },
    ...(args.vault && unsupported > 0 ? [{ address: args.vault, shareBps: unsupported * 90 }] : []),
    ...(args.split.treasury > 0 && args.treasuryWallet ? [{ address: args.treasuryWallet, shareBps: args.split.treasury * 90 }] : []),
    ...(args.split.team > 0 && args.teamWallet ? [{ address: args.teamWallet, shareBps: args.split.team * 90 }] : []),
  ].filter(item => item.shareBps > 0)
  const merged = new Map<string, { address: PublicKey; shareBps: number }>()
  for (const item of shareholders) {
    const key = item.address.toBase58()
    const old = merged.get(key)
    merged.set(key, { address: item.address, shareBps: (old?.shareBps || 0) + item.shareBps })
  }
  return [...merged.values()]
}

async function buildPump(args: DeployArgs, payer: PublicKey): Promise<PreparedTx[]> {
  const { connection, form, mint } = args
  const buySol = parseSolAmount(form.initialBuySol)
  const name = form.name.trim()
  const symbol = form.symbol.trim().toUpperCase()
  const uri = form.metadataUri.trim()

  const vault = optionalPublicKey(import.meta.env?.VITE_NOXARA_VAULT, 'VITE_NOXARA_VAULT')
  const unsupported = form.split.buybackBurn + form.split.holderRewards
  if (unsupported > 0 && !vault) {
    throw new Error('Buyback burn and holder rewards are not live on pump.fun yet, their executor is still being built. Set those two buckets to 0 and split between creator, treasury, and team, which are set on chain at deploy.')
  }

  const finalShareholders = pumpFeeShareholders({
    split: form.split, payer,
    treasuryWallet: form.split.treasury > 0 ? optionalPublicKey(form.treasuryWallet, 'Treasury wallet') : null,
    teamWallet: form.split.team > 0 ? optionalPublicKey(form.teamWallet, 'Team wallet') : null,
    vault, unsupported,
  })
  // Fee sharing gets its own transaction after create: create plus buy plus
  // sharing config is about 1621 bytes, far over the 1232 byte packet limit
  // Nas hit.
  const needsSharing = finalShareholders.length > 1 || finalShareholders[0]?.address.toBase58() !== payer.toBase58()

  const steps: PreparedTx[] = []
  // No ComputeBudget instruction here. It costs about 40 bytes (a new
  // program account key plus overhead) and pushed Nas's create plus buy
  // from 1207 to 1247 bytes, over the limit. Default compute is enough:
  // the same transaction simulated at about 193k units.
  if (buySol > 0) {
    const online = new OnlinePumpSdk(connection)
    const [global, feeConfig] = await Promise.all([online.fetchGlobal(), online.fetchFeeConfig()])
    const solAmount = firstBuyUnits(form)
    const quoteMint = pairMint(form)
    const amount = getBuyTokenAmountFromSolAmount({
      global, feeConfig, mintSupply: null, bondingCurve: null,
      amount: solAmount, quoteMint,
    })
    const createBuyIx = pairOf(form)==='SOL'
      ? await PUMP_SDK.createV2AndBuyInstructions({
          global, mint: mint.publicKey, name, symbol, uri,
          creator: payer, user: payer, amount, solAmount, mayhemMode: false,
        })
      : await PUMP_SDK.createV2AndBuyV2Instructions({
          global, mint: mint.publicKey, name, symbol, uri,
          creator: payer, user: payer, amount, quoteAmount: solAmount, mayhemMode: false,
          quoteMint, quoteTokenProgram: TOKEN_PROGRAM,
        })
    const combined = new Transaction().add(...createBuyIx)
    if (serializedTxSize(combined, payer) <= MAX_TX_BYTES) {
      steps.push({ label: 'pump.fun create token and first buy', tx: combined, signers: [mint] })
    } else {
      // Long name or metadata URI pushed create plus buy over the limit.
      // Split it: create first, then the first buy as its own transaction
      // built from the live bonding curve after create confirms.
      const createIx = await PUMP_SDK.createV2Instruction({
        mint: mint.publicKey, name, symbol, uri,
        creator: payer, user: payer, mayhemMode: false,
        ...(pairOf(form)==='SOL'?{}:{quoteMint, quoteTokenProgram: TOKEN_PROGRAM}),
      })
      steps.push({ label: 'pump.fun create token', tx: new Transaction().add(createIx), signers: [mint] })
      steps.push({
        label: 'pump.fun first buy',
        signers: [],
        buildTx: async () => {
          const mintInfo = await connection.getParsedAccountInfo(mint.publicKey, 'confirmed')
          if (!mintInfo.value) throw new Error('Token was created but its mint account is not readable yet. Wait a few seconds, then buy from the Trade menu.')
          const tokenProgram = mintInfo.value.owner
          const supplyText = (mintInfo.value.data as { parsed?: { info?: { supply?: string } } }).parsed?.info?.supply
          const [liveGlobal, liveFeeConfig, state] = await Promise.all([
            online.fetchGlobal(), online.fetchFeeConfig(),
            online.fetchBuyState(mint.publicKey, payer, tokenProgram),
          ])
          const expected = getBuyTokenAmountFromSolAmount({
            global: liveGlobal, feeConfig: liveFeeConfig,
            mintSupply: supplyText ? new BN(supplyText) : null,
            bondingCurve: state.bondingCurve, amount: solAmount, quoteMint,
          })
          const minimum = expected.mul(new BN(95)).div(new BN(100))
          const buyIx = pairOf(form)==='SOL'
            ? await PUMP_SDK.buyInstructions({
                global: liveGlobal,
                bondingCurveAccountInfo: state.bondingCurveAccountInfo,
                bondingCurve: state.bondingCurve,
                associatedUserAccountInfo: state.associatedUserAccountInfo,
                mint: mint.publicKey, user: payer,
                amount: minimum, solAmount, slippage: 0, tokenProgram,
              })
            : await PUMP_SDK.buyV2Instructions({
                global: liveGlobal,
                bondingCurveAccountInfo: state.bondingCurveAccountInfo,
                bondingCurve: state.bondingCurve,
                associatedUserAccountInfo: state.associatedUserAccountInfo,
                mint: mint.publicKey, user: payer,
                amount: minimum, quoteAmount: solAmount, slippage: 0, tokenProgram,
                quoteTokenProgram: TOKEN_PROGRAM,
              })
          return new Transaction().add(...buyIx)
        },
      })
    }
  } else {
    const createIx = await PUMP_SDK.createV2Instruction({
      mint: mint.publicKey, name, symbol, uri,
      creator: payer, user: payer, mayhemMode: false,
      ...(pairOf(form)==='SOL'?{}:{quoteMint: pairMint(form), quoteTokenProgram: TOKEN_PROGRAM}),
    })
    steps.push({ label: 'pump.fun create token', tx: new Transaction().add(createIx), signers: [mint] })
  }

  if (needsSharing) {
    const sharingIx: TransactionInstruction[] = [
      await PUMP_SDK.createFeeSharingConfig({ creator: payer, mint: mint.publicKey, pool: null }),
      await PUMP_SDK.updateFeeShares({
        authority: payer, mint: mint.publicKey, currentShareholders: [payer],
        newShareholders: finalShareholders, bondingCurveComplete: false,
      }),
    ]
    steps.push({ label: 'pump.fun set fee sharing', tx: new Transaction().add(...sharingIx), signers: [] })
  }

  return steps
}

async function build(args: DeployArgs): Promise<PreparedTx[]> {
  const payer = validate(args)
  args.onStatus(`Building ${args.form.route === 'meteora' ? 'Meteora DBC' : 'pump.fun'} transaction...`)
  return args.form.route === 'meteora' ? buildMeteora(args, payer) : buildPump(args, payer)
}

async function prepare(args: DeployArgs, item: PreparedTx) {
  const payer = args.wallet.publicKey!
  const tx = item.tx ?? await item.buildTx!()
  item.tx = tx
  const size = serializedTxSize(tx, payer)
  if (size > MAX_TX_BYTES) {
    throw new Error(`${item.label} is too large to send in one transaction (${size} bytes, limit ${MAX_TX_BYTES}). Shorten the token name or metadata URI, then try again. Nothing was sent.`)
  }
  const latest = await args.connection.getLatestBlockhash('confirmed')
  tx.feePayer = payer
  tx.recentBlockhash = latest.blockhash
  for (const signer of item.signers) tx.addSignature(signer.publicKey, Buffer.from(signer.sign(tx.serializeMessage())))
  return latest
}

export function simulationErrorText(label: string, err: unknown, logs?: string[] | null): string {
  const text = `${JSON.stringify(err)} ${(logs ?? []).join(' ')}`
  if (/insufficient|Attempt to debit/i.test(text)) {
    return `${label} cannot run yet: the connected wallet does not have enough SOL for the first buy plus gas and rent. Top up SOL, then try again. Nothing was sent.`
  }
  if (/already in use|already exists/i.test(text)) {
    return `${label} cannot run: this contract address or account already exists on chain. Search a new CA, then deploy again. Nothing was sent.`
  }
  return `${label} simulation did not pass, so nothing was sent and no wallet signature was asked. Check the token details, first buy amount, and wallet SOL balance, then simulate again.`
}

export async function simulateDeploy(args: DeployArgs): Promise<string> {
  const prepared = await build(args)
  const lines: string[] = []
  for (const [index, item] of prepared.entries()) {
    if (item.buildTx && index > 0) {
      lines.push(`${item.label}: runs as its own transaction after the previous step confirms, so it cannot be simulated before deploy.`)
      continue
    }
    await prepare(args, item)
    const sim = await args.connection.simulateTransaction(item.tx!)
    if (sim.value.err) {
      if (index > 0 && prepared.length > 1) {
        lines.push(`${item.label}: runs after the previous step confirms on chain, so it is simulated again at deploy time before signing.`)
      } else {
        throw new Error(simulationErrorText(item.label, sim.value.err, sim.value.logs))
      }
    } else {
      lines.push(`${item.label}: simulation clean. Units used ${sim.value.unitsConsumed ?? 'unknown'}.`)
    }
  }
  lines.push(`Mint: ${args.mint.publicKey.toBase58()}`)
  lines.push('No transaction was sent.')
  return lines.join('\n')
}

export async function deployToken(args: DeployArgs): Promise<string> {
  const prepared = await build(args)
  const signatures: string[] = []
  for (const [index, item] of prepared.entries()) {
    const step = prepared.length > 1 ? `Step ${index + 1} of ${prepared.length}: ` : ''
    args.onStatus(`${step}${item.label}. Building and simulating...`)
    const latest = await prepare(args, item)
    const sim = await args.connection.simulateTransaction(item.tx!)
    if (sim.value.err) {
      throw new Error(simulationErrorText(item.label, sim.value.err, sim.value.logs))
    }
    args.onStatus(`${step}${item.label}: simulation clean. Waiting for wallet signature...`)
    const signed = await args.wallet.signTransaction!(item.tx!)
    const signature = await args.connection.sendRawTransaction(signed.serialize(), { skipPreflight: false })
    args.onStatus(`${step}${item.label}: sent ${signature}. Waiting confirmation...`)
    await confirmSignature(args.connection, signature, latest.lastValidBlockHeight)
    signatures.push(`${item.label}: ${signature}`)
    args.onStepConfirmed?.(item.label, signature)
  }
  return `Deploy confirmed.\nMint: ${args.mint.publicKey.toBase58()}\n${signatures.join('\n')}`
}
