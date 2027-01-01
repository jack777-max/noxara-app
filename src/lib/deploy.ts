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
import type { LaunchForm } from './types.ts'
import { signerFromSeed, type MintSigner } from './mintSigner.ts'
import { confirmSignature } from './rpc.ts'

const NATIVE_MINT = new PublicKey('So11111111111111111111111111111111111111112')

export interface DeployArgs {
  connection: Connection
  wallet: WalletContextState
  form: LaunchForm
  mint: MintSigner
  onStatus: (message: string) => void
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

function validate(args: DeployArgs) {
  const { wallet, form } = args
  if (!wallet.publicKey || !wallet.signTransaction) throw new Error('Connect Phantom, Solflare, or Bitget Wallet first.')
  if (!form.name.trim() || !form.symbol.trim()) throw new Error('Token name and ticker are required.')
  if (!form.metadataUri.trim()) throw new Error('Metadata URI is required before deploy.')
  const buy = Number(form.initialBuySol || 0)
  if (!Number.isFinite(buy) || buy < 0) throw new Error('Initial buy SOL must be zero or more.')
  if (form.split.treasury > 0) optionalPublicKey(form.treasuryWallet, 'Treasury wallet')
  if (form.split.team > 0) optionalPublicKey(form.teamWallet, 'Team wallet')
  return wallet.publicKey
}

export function meteoraCurveConfig() {
  return buildCurveWithMarketCap({
    token: {
      tokenType: TokenType.SPLToken,
      tokenBaseDecimal: TokenDecimal.SIX,
      tokenQuoteDecimal: 9,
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
    initialMarketCap: 30,
    migrationMarketCap: 500,
  })
}

async function buildMeteora(args: DeployArgs, payer: PublicKey): Promise<PreparedTx[]> {
  const { connection, form, mint } = args
  const client = new DynamicBondingCurveClient(connection, 'confirmed')
  const buySol = Number(form.initialBuySol || 0)
  const firstBuyParam = buySol > 0 ? {
    buyer: payer,
    buyAmount: new BN(Math.floor(buySol * LAMPORTS_PER_SOL)),
    minimumAmountOut: new BN(1),
    referralTokenAccount: null,
  } : undefined
  const existingConfig = optionalPublicKey(import.meta.env.VITE_METEORA_DBC_CONFIG, 'VITE_METEORA_DBC_CONFIG')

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
  const feeClaimer = optionalPublicKey(import.meta.env.VITE_NOXARA_FEE_CLAIMER, 'VITE_NOXARA_FEE_CLAIMER') || new PublicKey('HW276Eu766oxVswfKYHJzuqYD9HTHc4LE3KBU417ARxE')
  const curveConfig = meteoraCurveConfig()
  const { createConfigTx, createPoolWithFirstBuyTx } = await client.partner.createConfigAndPoolWithFirstBuy({
    payer,
    config: configKeypair.publicKey,
    feeClaimer,
    leftoverReceiver: payer,
    quoteMint: NATIVE_MINT,
    ...curveConfig,
    preCreatePoolParam: {
      baseMint: mint.publicKey, name: form.name.trim(), symbol: form.symbol.trim().toUpperCase(),
      uri: form.metadataUri.trim(), poolCreator: payer,
    },
    firstBuyParam,
  })
  return [
    { label: `Meteora create Noxara config ${configKeypair.publicKey.toBase58()}`, tx: createConfigTx, signers: [signerFromSeed(configKeypair.publicKey.toBase58(), configKeypair.secretKey.slice(0, 32))] },
    { label: 'Meteora create pool', tx: createPoolWithFirstBuyTx, signers: [mint] },
  ]
}

async function buildPump(args: DeployArgs, payer: PublicKey): Promise<PreparedTx[]> {
  const { connection, form, mint } = args
  const buySol = Number(form.initialBuySol || 0)
  const name = form.name.trim()
  const symbol = form.symbol.trim().toUpperCase()
  const uri = form.metadataUri.trim()

  const vault = optionalPublicKey(import.meta.env.VITE_NOXARA_VAULT, 'VITE_NOXARA_VAULT')
  const unsupported = form.split.buybackBurn + form.split.holderRewards
  if (unsupported > 0 && !vault) {
    throw new Error('pump.fun deploy is connected, but buyback burn and holder rewards need VITE_NOXARA_VAULT set to the Noxara vault public key. Set those buckets to 0 for a direct creator, treasury, and team fee split, or deploy the vault first.')
  }

  const shareholders = [
    { address: payer, shareBps: form.split.creator * 100 },
    ...(vault && unsupported > 0 ? [{ address: vault, shareBps: unsupported * 100 }] : []),
    ...(form.split.treasury > 0 ? [{ address: optionalPublicKey(form.treasuryWallet, 'Treasury wallet')!, shareBps: form.split.treasury * 100 }] : []),
    ...(form.split.team > 0 ? [{ address: optionalPublicKey(form.teamWallet, 'Team wallet')!, shareBps: form.split.team * 100 }] : []),
  ].filter(item => item.shareBps > 0)

  const merged = new Map<string, { address: PublicKey; shareBps: number }>()
  for (const item of shareholders) {
    const key = item.address.toBase58()
    const old = merged.get(key)
    merged.set(key, { address: item.address, shareBps: (old?.shareBps || 0) + item.shareBps })
  }
  const finalShareholders = [...merged.values()]
  // Creator 100% needs no fee sharing config at all. Anything else gets its
  // own transaction after create: create plus buy plus sharing config is
  // about 1621 bytes, far over the 1232 byte packet limit Nas hit.
  const needsSharing = finalShareholders.length > 1 || finalShareholders[0]?.address.toBase58() !== payer.toBase58()

  const steps: PreparedTx[] = []
  // No ComputeBudget instruction here. It costs about 40 bytes (a new
  // program account key plus overhead) and pushed Nas's create plus buy
  // from 1207 to 1247 bytes, over the limit. Default compute is enough:
  // the same transaction simulated at about 193k units.
  if (buySol > 0) {
    const online = new OnlinePumpSdk(connection)
    const [global, feeConfig] = await Promise.all([online.fetchGlobal(), online.fetchFeeConfig()])
    const solAmount = new BN(Math.floor(buySol * LAMPORTS_PER_SOL))
    const amount = getBuyTokenAmountFromSolAmount({
      global, feeConfig, mintSupply: null, bondingCurve: null,
      amount: solAmount, quoteMint: NATIVE_MINT,
    })
    const createBuyIx = await PUMP_SDK.createV2AndBuyInstructions({
      global, mint: mint.publicKey, name, symbol, uri,
      creator: payer, user: payer, amount, solAmount, mayhemMode: false,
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
            bondingCurve: state.bondingCurve, amount: solAmount, quoteMint: NATIVE_MINT,
          })
          const minimum = expected.mul(new BN(95)).div(new BN(100))
          const buyIx = await PUMP_SDK.buyInstructions({
            global: liveGlobal,
            bondingCurveAccountInfo: state.bondingCurveAccountInfo,
            bondingCurve: state.bondingCurve,
            associatedUserAccountInfo: state.associatedUserAccountInfo,
            mint: mint.publicKey, user: payer,
            amount: minimum, solAmount, slippage: 0, tokenProgram,
          })
          return new Transaction().add(...buyIx)
        },
      })
    }
  } else {
    const createIx = await PUMP_SDK.createV2Instruction({
      mint: mint.publicKey, name, symbol, uri,
      creator: payer, user: payer, mayhemMode: false,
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
      const logs = sim.value.logs?.slice(-8).join('\n') || ''
      if (index > 0 && prepared.length > 1) {
        lines.push(`${item.label}: cannot fully simulate before the previous transaction is confirmed on chain. Simulation error: ${JSON.stringify(sim.value.err)}\n${logs}`)
      } else {
        throw new Error(`${item.label} simulation failed: ${JSON.stringify(sim.value.err)}\n${logs}`)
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
    const dependentPool = prepared.length > 1 && item.label.includes('create pool')
    if (sim.value.err && !dependentPool) {
      throw new Error(`${item.label} simulation failed before signing: ${JSON.stringify(sim.value.err)}\n${sim.value.logs?.slice(-8).join('\n') || ''}`)
    }
    args.onStatus(`${step}${item.label}: simulation ${sim.value.err ? 'needs confirmed config first' : 'clean'}. Waiting for wallet signature...`)
    const signed = await args.wallet.signTransaction!(item.tx!)
    const signature = await args.connection.sendRawTransaction(signed.serialize(), { skipPreflight: false })
    args.onStatus(`${step}${item.label}: sent ${signature}. Waiting confirmation...`)
    await confirmSignature(args.connection, signature, latest.lastValidBlockHeight)
    signatures.push(`${item.label}: ${signature}`)
  }
  return `Deploy confirmed.\nMint: ${args.mint.publicKey.toBase58()}\n${signatures.join('\n')}`
}
