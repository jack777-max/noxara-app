import assert from 'node:assert/strict'
import BN from 'bn.js'
import { OnlinePumpSdk, PUMP_SDK, getBuyTokenAmountFromSolAmount } from '@pump-fun/pump-sdk'
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction } from '@solana/web3.js'
import { MAX_TX_BYTES, serializedTxSize } from '../src/lib/deploy.ts'

// Nas hit "Transaction too large: 1247 > 1232" deploying pump.fun
// Post-Quantum SVM $SOLJR, first buy 1 SOL, creator 100%. The app added a
// ComputeBudget instruction costing about 40 bytes on top of the SDK
// create plus buy at 1207 bytes. This test rebuilds that exact shape the
// way the app does now, no compute budget, creator 100% so no fee sharing
// instructions, and proves it fits and simulates.
const connection = new Connection('https://solana-rpc.publicnode.com', 'confirmed')
const payer = new PublicKey('BVoJN1meL3HxGskmGJwYBXFcfNZc64D27C6y1mm5W1og')
const mint = Keypair.generate()
const uri = 'https://gateway.pinata.cloud/ipfs/QmTD2B1pbSBXThxZhS9RjHa7sPvrF1foYovnLLQPKrQiRD'
const online = new OnlinePumpSdk(connection)
const [global, feeConfig] = await Promise.all([online.fetchGlobal(), online.fetchFeeConfig()])
const solAmount = new BN(LAMPORTS_PER_SOL)
const amount = getBuyTokenAmountFromSolAmount({
  global, feeConfig, mintSupply: null, bondingCurve: null,
  amount: solAmount, quoteMint: new PublicKey('So11111111111111111111111111111111111111112'),
})
const createBuyIx = await PUMP_SDK.createV2AndBuyInstructions({
  global, mint: mint.publicKey, name: 'Post-Quantum SVM', symbol: 'SOLJR', uri,
  creator: payer, user: payer, amount, solAmount, mayhemMode: false,
})
const tx = new Transaction().add(...createBuyIx)
const size = serializedTxSize(tx, payer)
console.log(`nas config create+buy bytes=${size} limit=${MAX_TX_BYTES}`)
assert.ok(size <= MAX_TX_BYTES, `create+buy ${size} over ${MAX_TX_BYTES}`)

const latest = await connection.getLatestBlockhash('confirmed')
tx.feePayer = payer
tx.recentBlockhash = latest.blockhash
tx.partialSign(mint)
const sim = await connection.simulateTransaction(tx)
console.log(`nas config simulation err=${JSON.stringify(sim.value.err)} units=${sim.value.unitsConsumed ?? 'unknown'}`)
assert.ok(!/too large/i.test(JSON.stringify(sim.value.err)), 'simulation must not fail on size')

// Split fee sharing runs as its own transaction after create. Prove that
// step fits on its own, since combined with create+buy it was about 1621.
const sharingIx = [
  await PUMP_SDK.createFeeSharingConfig({ creator: payer, mint: mint.publicKey, pool: null }),
  await PUMP_SDK.updateFeeShares({
    authority: payer, mint: mint.publicKey, currentShareholders: [payer],
    newShareholders: [
      { address: payer, shareBps: 5000 },
      { address: Keypair.generate().publicKey, shareBps: 5000 },
    ],
    bondingCurveComplete: false,
  }),
]
const sharingSize = serializedTxSize(new Transaction().add(...sharingIx), payer)
console.log(`fee sharing step bytes=${sharingSize}`)
assert.ok(sharingSize <= MAX_TX_BYTES)

// Long name or URI: create alone must still fit so the split path works.
const longCreateIx = await PUMP_SDK.createV2Instruction({
  mint: mint.publicKey, name: 'A Very Long Token Name For Size Testing Purposes', symbol: 'LONGNAME',
  uri: 'https://gateway.pinata.cloud/ipfs/QmTD2B1pbSBXThxZhS9RjHa7sPvrF1foYovnLLQPKrQiRD?filename=metadata.json',
  creator: payer, user: payer, mayhemMode: false,
})
const longSize = serializedTxSize(new Transaction().add(longCreateIx), payer)
console.log(`long name create only bytes=${longSize}`)
assert.ok(longSize <= MAX_TX_BYTES)
console.log('deploy size tests passed')

// Meteora DBC deploy sizes, same audit: config tx and pool plus first buy
// must stay under the packet limit too.
import { ActivationType, BaseFeeMode, CollectFeeMode, DammV2DynamicFeeMode, DynamicBondingCurveClient, MigrationFeeOption, MigrationOption, MigratedCollectFeeMode, TokenDecimal, TokenType, buildCurveWithMarketCap } from '@meteora-ag/dynamic-bonding-curve-sdk'
const curve = buildCurveWithMarketCap({
  token: { tokenType: TokenType.SPLToken, tokenBaseDecimal: TokenDecimal.SIX, tokenQuoteDecimal: 9, tokenAuthorityOption: 0, totalTokenSupply: 1_000_000_000, leftover: 0 },
  fee: { baseFeeParams: { baseFeeMode: BaseFeeMode.FeeSchedulerLinear, feeSchedulerParam: { startingFeeBps: 300, endingFeeBps: 300, numberOfPeriod: 0, totalDuration: 0 } }, dynamicFeeEnabled: false, collectFeeMode: CollectFeeMode.QuoteToken, creatorTradingFeePercentage: 87, poolCreationFee: 0, enableFirstSwapWithMinFee: false },
  migration: { migrationOption: MigrationOption.MET_DAMM_V2, migrationFeeOption: MigrationFeeOption.Customizable, migrationFee: { feePercentage: 0, creatorFeePercentage: 0 }, migratedPoolFee: { collectFeeMode: MigratedCollectFeeMode.QuoteToken, dynamicFee: DammV2DynamicFeeMode.Disabled, poolFeeBps: 300, compoundingFeeBps: 0 } },
  liquidityDistribution: { partnerLiquidityPercentage: 0, partnerPermanentLockedLiquidityPercentage: 4, creatorLiquidityPercentage: 0, creatorPermanentLockedLiquidityPercentage: 96 },
  lockedVesting: { totalLockedVestingAmount: 0, numberOfVestingPeriod: 0, cliffUnlockAmount: 0, totalVestingDuration: 0, cliffDurationFromMigrationTime: 0 },
  activationType: ActivationType.Slot, initialMarketCap: 30, migrationMarketCap: 500,
})
const meteoraClient = new DynamicBondingCurveClient(connection, 'confirmed')
const configKeypair = Keypair.generate()
const { createConfigTx, createPoolWithFirstBuyTx } = await meteoraClient.partner.createConfigAndPoolWithFirstBuy({
  payer, config: configKeypair.publicKey,
  feeClaimer: new PublicKey('HW276Eu766oxVswfKYHJzuqYD9HTHc4LE3KBU417ARxE'),
  leftoverReceiver: payer,
  quoteMint: new PublicKey('So11111111111111111111111111111111111111112'),
  ...curve,
  preCreatePoolParam: { baseMint: mint.publicKey, name: 'Post-Quantum SVM', symbol: 'SOLJR', uri, poolCreator: payer },
  firstBuyParam: { buyer: payer, buyAmount: new BN(LAMPORTS_PER_SOL), minimumAmountOut: new BN(1), referralTokenAccount: null },
})
const configSize = serializedTxSize(createConfigTx, payer)
const poolSize = serializedTxSize(createPoolWithFirstBuyTx, payer)
console.log(`meteora createConfig bytes=${configSize}, createPool+firstBuy bytes=${poolSize}`)
assert.ok(configSize <= MAX_TX_BYTES && poolSize <= MAX_TX_BYTES)
console.log('meteora deploy size tests passed')
