import assert from 'node:assert/strict'
import BN from 'bn.js'
import { Connection, Keypair, PublicKey, Transaction } from '@solana/web3.js'
import { OnlinePumpSdk, PUMP_SDK, getBuyTokenAmountFromSolAmount } from '@pump-fun/pump-sdk'
import { DynamicBondingCurveClient } from '@meteora-ag/dynamic-bonding-curve-sdk'
import { simulateDeploy, firstBuyUnits, pairMint } from '../src/lib/deploy.ts'
import { pairLive, PAIR_MINTS } from '../src/lib/types.ts'
import { signerFromSeed } from '../src/lib/mintSigner.ts'
import { RPC_ENDPOINTS, rpcFetch } from '../src/lib/rpc.ts'

const connection = new Connection(RPC_ENDPOINTS[0], { commitment: 'confirmed', fetch: rpcFetch, disableRetryOnRateLimit: true })
// Public wallet holding SOL, USDC and USDT, simulation only, never signs.
const payer = new PublicKey('AC5RDfQFmDS1deWZos921JfqscXdByf8BKHs5ACWjtW2')
const wallet = { publicKey: payer, signTransaction: async () => { throw new Error('test must not sign') } }
const uri = 'https://gateway.pinata.cloud/ipfs/QmTD2B1pbSBXThxZhS9RjHa7sPvrF1foYovnLLQPKrQiRD'
const base = { name: 'Noxara Pair Test', symbol: 'NPT', description: '', metadataUri: uri, website: '', twitter: '', telegram: '', initialBuySol: '10', split: { creator: 100, buybackBurn: 0, holderRewards: 0, treasury: 0, team: 0 }, treasuryWallet: '', teamWallet: '' }
const mintSigner = () => { const kp = Keypair.generate(); return signerFromSeed(kp.publicKey.toBase58(), kp.secretKey.slice(0, 32)) }

assert.equal(pairLive('meteora', 'USDT'), true)
assert.equal(pairLive('pump', 'USDC'), true)
assert.equal(pairLive('pump', 'USDT'), false)
assert.equal(firstBuyUnits({ ...base, route: 'pump', pair: 'USDC' }).toString(), '10000000')
assert.equal(pairMint({ ...base, route: 'meteora', pair: 'USDT' }).toBase58(), PAIR_MINTS.USDT)
console.log('pair rules ok')

for (const [route, pair] of [['meteora', 'USDC'], ['meteora', 'USDT'], ['pump', 'USDC']]) {
  const out = await simulateDeploy({ connection, wallet, form: { ...base, route, pair }, mint: mintSigner(), onStatus: () => {} })
  console.log(`SIMULATE ${route} ${pair}:\n${out}`)
  assert.match(out, /simulation clean/)
}

// Meteora pool plus first buy against a live USDC and USDT config from the
// Meteora DBC API, so the pool step is simulated clean too, not only config.
const client = new DynamicBondingCurveClient(connection, 'confirmed')
for (const pair of ['USDC', 'USDT']) {
  const url = `https://dbc.datapi.meteora.ag/pools?filter_by=${encodeURIComponent(`token_y=${PAIR_MINTS[pair]}`)}&limit=20`
  const data = await (await fetch(url)).json()
  let sim = null
  for (const row of data.data) {
    try {
      const tx = await client.creator.createPoolWithFirstBuy({
        createPoolParam: { name: base.name, symbol: base.symbol, uri, payer, poolCreator: payer, config: new PublicKey(row.pool_config_address), baseMint: Keypair.generate().publicKey },
        firstBuyParam: { buyer: payer, buyAmount: new BN(10_000_000), minimumAmountOut: new BN(1), referralTokenAccount: null },
      })
      tx.feePayer = payer
      tx.recentBlockhash = (await connection.getLatestBlockhash('confirmed')).blockhash
      sim = await connection.simulateTransaction(tx)
      if (!sim.value.err) break
    } catch { sim = null }
  }
  assert.ok(sim && !sim.value.err, `no clean live ${pair} pool simulation`)
  console.log(`METEORA POOL+FIRSTBUY ${pair} err=${JSON.stringify(sim.value.err)} units=${sim.value.unitsConsumed}`)
}

// Pump USDC first buy: create plus buy is 1505 bytes so the app splits it;
// buyV2 itself simulates clean on a live USDC-paired pump coin.
{
  const online = new OnlinePumpSdk(connection)
  const mint = new PublicKey('Dw2DQtM4KYTXdSRWfBQ2EPJijuZ2eW7z9JZ5c6jMpump')
  const usdc = new PublicKey(PAIR_MINTS.USDC)
  const info = await connection.getParsedAccountInfo(mint)
  const [global, feeConfig, state] = await Promise.all([online.fetchGlobal(), online.fetchFeeConfig(), online.fetchBuyState(mint, payer, info.value.owner, usdc)])
  assert.equal(state.quoteMint.toBase58(), PAIR_MINTS.USDC)
  const quoteAmount = new BN(10_000_000)
  const amount = getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: null, bondingCurve: state.bondingCurve, amount: quoteAmount, quoteMint: usdc })
  const ix = await PUMP_SDK.buyV2Instructions({ global, bondingCurveAccountInfo: state.bondingCurveAccountInfo, bondingCurve: state.bondingCurve, associatedUserAccountInfo: state.associatedUserAccountInfo, mint, user: payer, amount: amount.mul(new BN(95)).div(new BN(100)), quoteAmount, slippage: 0, tokenProgram: info.value.owner, quoteTokenProgram: new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA') })
  const tx = new Transaction().add(...ix)
  tx.feePayer = payer
  tx.recentBlockhash = (await connection.getLatestBlockhash('confirmed')).blockhash
  const sim = await connection.simulateTransaction(tx)
  console.log(`PUMP BUYV2 USDC err=${JSON.stringify(sim.value.err)} units=${sim.value.unitsConsumed}`)
  assert.equal(sim.value.err, null)
}

await assert.rejects(
  simulateDeploy({ connection, wallet, form: { ...base, route: 'pump', pair: 'USDT' }, mint: mintSigner(), onStatus: () => {} }),
  /pump\.fun does not support a USDT pair/,
)
console.log('pump USDT blocked ok')
console.log('pair tests passed')
