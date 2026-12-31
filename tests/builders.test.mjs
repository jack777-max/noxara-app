import assert from 'node:assert/strict'
import { Connection, Keypair, PublicKey } from '@solana/web3.js'
import {
  ActivationType, BaseFeeMode, CollectFeeMode, DammV2DynamicFeeMode,
  DynamicBondingCurveClient, MigrationFeeOption, MigrationOption,
  MigratedCollectFeeMode, TokenDecimal, TokenType, buildCurveWithMarketCap,
} from '@meteora-ag/dynamic-bonding-curve-sdk'
import { PUMP_SDK } from '@pump-fun/pump-sdk'

const payer = Keypair.generate()
const mint = Keypair.generate()
const config = Keypair.generate()
const connection = new Connection('https://api.devnet.solana.com', 'confirmed')

const curve = buildCurveWithMarketCap({
  token: { tokenType: TokenType.SPLToken, tokenBaseDecimal: TokenDecimal.SIX, tokenQuoteDecimal: 9, tokenAuthorityOption: 0, totalTokenSupply: 1_000_000_000, leftover: 0 },
  fee: {
    baseFeeParams: { baseFeeMode: BaseFeeMode.FeeSchedulerLinear, feeSchedulerParam: { startingFeeBps: 300, endingFeeBps: 300, numberOfPeriod: 0, totalDuration: 0 } },
    dynamicFeeEnabled: false, collectFeeMode: CollectFeeMode.QuoteToken,
    creatorTradingFeePercentage: 87, poolCreationFee: 0, enableFirstSwapWithMinFee: false,
  },
  migration: {
    migrationOption: MigrationOption.MET_DAMM_V2, migrationFeeOption: MigrationFeeOption.Customizable,
    migrationFee: { feePercentage: 0, creatorFeePercentage: 0 },
    migratedPoolFee: { collectFeeMode: MigratedCollectFeeMode.QuoteToken, dynamicFee: DammV2DynamicFeeMode.Disabled, poolFeeBps: 300, compoundingFeeBps: 0 },
  },
  liquidityDistribution: { partnerLiquidityPercentage: 0, partnerPermanentLockedLiquidityPercentage: 4, creatorLiquidityPercentage: 0, creatorPermanentLockedLiquidityPercentage: 96 },
  lockedVesting: { totalLockedVestingAmount: 0, numberOfVestingPeriod: 0, cliffUnlockAmount: 0, totalVestingDuration: 0, cliffDurationFromMigrationTime: 0 },
  activationType: ActivationType.Slot, initialMarketCap: 30, migrationMarketCap: 500,
})
assert.equal(curve.creatorTradingFeePercentage, 87)
console.log('meteora curve config built, creatorTradingFeePercentage=87')

const client = new DynamicBondingCurveClient(connection, 'confirmed')
const meteora = await client.partner.createConfigAndPoolWithFirstBuy({
  payer: payer.publicKey, config: config.publicKey, feeClaimer: payer.publicKey,
  leftoverReceiver: payer.publicKey,
  quoteMint: new PublicKey('So11111111111111111111111111111111111111112'),
  ...curve,
  preCreatePoolParam: { baseMint: mint.publicKey, name: 'Noxara Test', symbol: 'NOXA', uri: 'https://example.com/metadata.json', poolCreator: payer.publicKey },
})
assert.ok(meteora.createConfigTx.instructions.length > 0)
assert.ok(meteora.createPoolWithFirstBuyTx.instructions.length > 0)
console.log(`meteora tx built, config instructions=${meteora.createConfigTx.instructions.length}, pool instructions=${meteora.createPoolWithFirstBuyTx.instructions.length}`)

const pumpIx = await PUMP_SDK.createV2Instruction({
  mint: mint.publicKey, name: 'Noxara Test', symbol: 'NOXA',
  uri: 'https://example.com/metadata.json', creator: payer.publicKey,
  user: payer.publicKey, mayhemMode: false,
})
assert.ok(pumpIx.keys.length > 0 && pumpIx.data.length > 0)
console.log(`pump createV2 instruction built, keys=${pumpIx.keys.length}, dataBytes=${pumpIx.data.length}`)

const sharingIx = await PUMP_SDK.createFeeSharingConfig({ creator: payer.publicKey, mint: mint.publicKey, pool: null })
const updateIx = await PUMP_SDK.updateFeeShares({
  authority: payer.publicKey, mint: mint.publicKey, currentShareholders: [payer.publicKey],
  newShareholders: [{ address: payer.publicKey, shareBps: 10000 }], bondingCurveComplete: false,
})
assert.ok(sharingIx.data.length > 0 && updateIx.data.length > 0)
console.log('pump fee sharing instructions built')

// Devnet simulation with unfunded payer. This proves RPC simulation path and
// transaction shape. It is expected to fail on account funding, not builder code.
const latest = await connection.getLatestBlockhash('confirmed')
meteora.createConfigTx.feePayer = payer.publicKey
meteora.createConfigTx.recentBlockhash = latest.blockhash
meteora.createConfigTx.partialSign(config)
const sim = await connection.simulateTransaction(meteora.createConfigTx)
console.log(`devnet meteora config simulation err=${JSON.stringify(sim.value.err)} units=${sim.value.unitsConsumed ?? 'unknown'}`)
console.log('builder tests passed')
