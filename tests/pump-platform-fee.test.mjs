import assert from 'node:assert/strict'
import { OnlinePumpSdk, PUMP_SDK } from '@pump-fun/pump-sdk'
import { Connection, Keypair, PublicKey, Transaction } from '@solana/web3.js'
import { MAX_TX_BYTES, pumpFeeShareholders, serializedTxSize } from '../src/lib/deploy.ts'
import { PLATFORM_WALLET } from '../src/lib/types.ts'

// Platform takes 1000 bps of the pump.fun creator fee (10% of 0.3% of
// volume). Deployer buckets share the remaining 9000 bps.
const payer = new PublicKey('BVoJN1meL3HxGskmGJwYBXFcfNZc64D27C6y1mm5W1og')
const byAddress = holders => Object.fromEntries(holders.map(h => [h.address.toBase58(), h.shareBps]))

const creatorOnly = pumpFeeShareholders({
  split: { creator: 100, buybackBurn: 0, holderRewards: 0, treasury: 0, team: 0 }, payer,
})
assert.deepEqual(byAddress(creatorOnly), { [PLATFORM_WALLET]: 1000, [payer.toBase58()]: 9000 })
console.log('creator 100% shareholders ok')

const treasury = Keypair.generate().publicKey
const team = Keypair.generate().publicKey
const split = pumpFeeShareholders({
  split: { creator: 50, buybackBurn: 0, holderRewards: 0, treasury: 30, team: 20 },
  payer, treasuryWallet: treasury, teamWallet: team,
})
assert.deepEqual(byAddress(split), {
  [PLATFORM_WALLET]: 1000, [payer.toBase58()]: 4500,
  [treasury.toBase58()]: 2700, [team.toBase58()]: 1800,
})
assert.equal(split.reduce((sum, h) => sum + h.shareBps, 0), 10000)
console.log('treasury team split shareholders ok')

// Deployer is the platform wallet itself: shares merge into one entry.
const merged = pumpFeeShareholders({
  split: { creator: 100, buybackBurn: 0, holderRewards: 0, treasury: 0, team: 0 },
  payer: new PublicKey(PLATFORM_WALLET),
})
assert.deepEqual(byAddress(merged), { [PLATFORM_WALLET]: 10000 })
console.log('platform deployer merge ok')

const sizeMint = Keypair.generate().publicKey
const sizeTx = new Transaction().add(
  await PUMP_SDK.createFeeSharingConfig({ creator: payer, mint: sizeMint, pool: null }),
  await PUMP_SDK.updateFeeShares({
    authority: payer, mint: sizeMint, currentShareholders: [payer],
    newShareholders: creatorOnly, bondingCurveComplete: false,
  }),
)
const size = serializedTxSize(sizeTx, payer)
console.log(`pump fee sharing step bytes=${size} limit=${MAX_TX_BYTES}`)
assert.ok(size <= MAX_TX_BYTES)

// Simulate create plus fee sharing exactly as deploy builds the sharing
// step. Deploy sends sharing as its own transaction after create confirms
// (804 bytes above); for a read only simulation both run in one short
// transaction with a funded public account as creator, because simulation
// does not verify signatures and the known Noxara creators hold no SOL.
let connection = null
for (const endpoint of ['https://solana.dad', 'https://solana-mainnet.gateway.tatum.io']) {
  const candidate = new Connection(endpoint, 'confirmed')
  try { await candidate.getLatestBlockhash('confirmed'); connection = candidate; break } catch { /* next endpoint */ }
}
assert.ok(connection, 'a public RPC endpoint must answer')
const global = await new OnlinePumpSdk(connection).fetchGlobal()
const simPayer = global.authority
const simMint = Keypair.generate()
const simHolders = pumpFeeShareholders({
  split: { creator: 100, buybackBurn: 0, holderRewards: 0, treasury: 0, team: 0 }, payer: simPayer,
})
const simTx = new Transaction().add(
  await PUMP_SDK.createV2Instruction({
    mint: simMint.publicKey, name: 'A', symbol: 'A', uri: 'https://x.co/a.json',
    creator: simPayer, user: simPayer, mayhemMode: false,
  }),
  await PUMP_SDK.createFeeSharingConfig({ creator: simPayer, mint: simMint.publicKey, pool: null }),
  await PUMP_SDK.updateFeeShares({
    authority: simPayer, mint: simMint.publicKey, currentShareholders: [simPayer],
    newShareholders: simHolders, bondingCurveComplete: false,
  }),
)
console.log(`combined create plus sharing simulation bytes=${serializedTxSize(simTx, simPayer)}`)
simTx.feePayer = simPayer
simTx.recentBlockhash = (await connection.getLatestBlockhash('confirmed')).blockhash
simTx.partialSign(simMint)
const sim = await connection.simulateTransaction(simTx)
console.log(`pump fee sharing simulation err=${JSON.stringify(sim.value.err)} units=${sim.value.unitsConsumed ?? 'unknown'}`)
assert.equal(sim.value.err, null, `fee sharing simulation must be clean: ${(sim.value.logs || []).join(' | ')}`)
console.log('pump platform fee tests passed')
