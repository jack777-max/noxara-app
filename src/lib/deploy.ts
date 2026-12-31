import BN from 'bn.js'
import {
  ActivationType, BaseFeeMode, CollectFeeMode, DammV2DynamicFeeMode,
  DynamicBondingCurveClient, MigrationFeeOption, MigrationOption,
  MigratedCollectFeeMode, TokenDecimal, TokenType, buildCurveWithMarketCap,
} from '@meteora-ag/dynamic-bonding-curve-sdk'
import { OnlinePumpSdk, PUMP_SDK, getBuyTokenAmountFromSolAmount } from '@pump-fun/pump-sdk'
import {
  ComputeBudgetProgram, Connection, Keypair, LAMPORTS_PER_SOL, PublicKey,
  Transaction, type TransactionInstruction,
} from '@solana/web3.js'
import type { WalletContextState } from '@solana/wallet-adapter-react'
import type { LaunchForm } from './types'
import { signerFromSeed, type MintSigner } from './mintSigner'

const NATIVE_MINT = new PublicKey('So11111111111111111111111111111111111111112')

export interface DeployArgs {
  connection: Connection
  wallet: WalletContextState
  form: LaunchForm
  mint: MintSigner
  onStatus: (message: string) => void
}

interface PreparedTx { label: string; tx: Transaction; signers: MintSigner[] }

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
  const instructions: TransactionInstruction[] = [ComputeBudgetProgram.setComputeUnitLimit({ units: 500_000 })]

  if (buySol > 0) {
    const online = new OnlinePumpSdk(connection)
    const [global, feeConfig] = await Promise.all([online.fetchGlobal(), online.fetchFeeConfig()])
    const solAmount = new BN(Math.floor(buySol * LAMPORTS_PER_SOL))
    const amount = getBuyTokenAmountFromSolAmount({
      global, feeConfig, mintSupply: null, bondingCurve: null,
      amount: solAmount, quoteMint: NATIVE_MINT,
    })
    instructions.push(...await PUMP_SDK.createV2AndBuyInstructions({
      global, mint: mint.publicKey, name: form.name.trim(), symbol: form.symbol.trim().toUpperCase(),
      uri: form.metadataUri.trim(), creator: payer, user: payer, amount, solAmount, mayhemMode: false,
    }))
  } else {
    instructions.push(await PUMP_SDK.createV2Instruction({
      mint: mint.publicKey, name: form.name.trim(), symbol: form.symbol.trim().toUpperCase(),
      uri: form.metadataUri.trim(), creator: payer, user: payer, mayhemMode: false,
    }))
  }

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
  const needsSharing = finalShareholders.length > 1 || finalShareholders[0]?.address.toBase58() !== payer.toBase58()
  if (needsSharing) {
    instructions.push(await PUMP_SDK.createFeeSharingConfig({ creator: payer, mint: mint.publicKey, pool: null }))
    instructions.push(await PUMP_SDK.updateFeeShares({
      authority: payer, mint: mint.publicKey, currentShareholders: [payer],
      newShareholders: finalShareholders, bondingCurveComplete: false,
    }))
  }

  return [{ label: 'pump.fun create token', tx: new Transaction().add(...instructions), signers: [mint] }]
}

async function build(args: DeployArgs): Promise<PreparedTx[]> {
  const payer = validate(args)
  args.onStatus(`Building ${args.form.route === 'meteora' ? 'Meteora DBC' : 'pump.fun'} transaction...`)
  return args.form.route === 'meteora' ? buildMeteora(args, payer) : buildPump(args, payer)
}

async function prepare(args: DeployArgs, item: PreparedTx) {
  const payer = args.wallet.publicKey!
  const latest = await args.connection.getLatestBlockhash('confirmed')
  item.tx.feePayer = payer
  item.tx.recentBlockhash = latest.blockhash
  for (const signer of item.signers) item.tx.addSignature(signer.publicKey, Buffer.from(signer.sign(item.tx.serializeMessage())))
  return latest
}

export async function simulateDeploy(args: DeployArgs): Promise<string> {
  const prepared = await build(args)
  const lines: string[] = []
  for (const [index, item] of prepared.entries()) {
    await prepare(args, item)
    const sim = await args.connection.simulateTransaction(item.tx)
    if (sim.value.err) {
      const logs = sim.value.logs?.slice(-8).join('\n') || ''
      if (index > 0 && prepared.length > 1) {
        lines.push(`${item.label}: cannot fully simulate before the config transaction is confirmed on chain. Simulation error: ${JSON.stringify(sim.value.err)}\n${logs}`)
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
  for (const item of prepared) {
    const latest = await prepare(args, item)
    const sim = await args.connection.simulateTransaction(item.tx)
    const dependentPool = prepared.length > 1 && item.label.includes('create pool')
    if (sim.value.err && !dependentPool) {
      throw new Error(`${item.label} simulation failed before signing: ${JSON.stringify(sim.value.err)}\n${sim.value.logs?.slice(-8).join('\n') || ''}`)
    }
    args.onStatus(`${item.label}: simulation ${sim.value.err ? 'needs confirmed config first' : 'clean'}. Waiting for wallet signature...`)
    const signed = await args.wallet.signTransaction!(item.tx)
    const signature = await args.connection.sendRawTransaction(signed.serialize(), { skipPreflight: false })
    args.onStatus(`${item.label}: sent ${signature}. Waiting confirmation...`)
    await args.connection.confirmTransaction({ signature, blockhash: latest.blockhash, lastValidBlockHeight: latest.lastValidBlockHeight }, 'confirmed')
    signatures.push(`${item.label}: ${signature}`)
  }
  return `Deploy confirmed.\nMint: ${args.mint.publicKey.toBase58()}\n${signatures.join('\n')}`
}
