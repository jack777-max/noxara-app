import { Connection, Keypair, PublicKey } from '@solana/web3.js'
import { checkClaimable, buildClaimTransaction, lamportsToSol } from '../src/lib/claim.ts'
import { quoteTrade, buildTradeTransaction, unitsToDecimal } from '../src/lib/trade.ts'
import { simulateDeploy, serializedTxSize } from '../src/lib/deploy.ts'
import { signerFromSeed } from '../src/lib/mintSigner.ts'
import { RPC_ENDPOINTS, rpcFetch } from '../src/lib/rpc.ts'

const connection = new Connection(RPC_ENDPOINTS[0], { commitment:'confirmed', fetch: rpcFetch, disableRetryOnRateLimit:true })
const payer = new PublicKey('BVoJN1meL3HxGskmGJwYBXFcfNZc64D27C6y1mm5W1og') // Nas public wallet, read/sim only
const wallet = { publicKey: payer, signTransaction: async () => { throw new Error('audit must not sign') } }
const BURNOVA = 'GvJKMdQ74M2KTjyegc1ro5J7xPsQpgEWer12eVS1BurN'
const PUMP = '6miqaVPfsta2ZuByKVwUteaueXGjVrHrco3ePYYypump'
const uri = 'https://gateway.pinata.cloud/ipfs/QmTD2B1pbSBXThxZhS9RjHa7sPvrF1foYovnLLQPKrQiRD'
const baseForm = { name:'Post-Quantum SVM', symbol:'SOLJR', description:'audit', metadataUri:uri, website:'https://noxasol.fun', twitter:'', telegram:'', initialBuySol:'1,2', split:{creator:100,buybackBurn:0,holderRewards:0,treasury:0,team:0}, treasuryWallet:'', teamWallet:'' }
function mintSigner(){ const kp=Keypair.generate(); return signerFromSeed(kp.publicKey.toBase58(), kp.secretKey.slice(0,32)) }

for (const route of ['pump','meteora']) {
  try {
    const out = await simulateDeploy({ connection, wallet, form:{...baseForm, route}, mint:mintSigner(), onStatus:()=>{} })
    console.log(`SIMULATE ${route}:\n${out}`)
  } catch(e){ console.log(`SIMULATE ${route} ERROR: ${e.message}`) }
}
// validation paths
for (const [label, form] of [
  ['meteora split', {...baseForm, route:'meteora', split:{creator:40,buybackBurn:25,holderRewards:15,treasury:10,team:10}, treasuryWallet:payer.toBase58(), teamWallet:payer.toBase58()}],
  ['pump treasury missing wallet', {...baseForm, route:'pump', split:{creator:50,buybackBurn:0,holderRewards:0,treasury:50,team:0}}],
  ['pump buyback bucket', {...baseForm, route:'pump', split:{creator:50,buybackBurn:50,holderRewards:0,treasury:0,team:0}}],
]) {
  try { await simulateDeploy({ connection, wallet, form, mint:mintSigner(), onStatus:()=>{} }); console.log(`VALIDATE ${label}: NOT BLOCKED`) }
  catch(e){ console.log(`VALIDATE ${label}: blocked: ${e.message}`) }
}
for (const [label, mint] of [['meteora BURNOVA', BURNOVA], ['pump MOON', PUMP]]) {
  for (const side of ['buy','sell']) {
    try {
      const q = await quoteTrade(connection, mint, side, side==='buy'?'0.01':'1000', 1)
      const tx = await buildTradeTransaction(connection, q, payer)
      tx.feePayer = payer; tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash
      const size = serializedTxSize(tx, payer)
      const sim = await connection.simulateTransaction(tx)
      console.log(`TRADE ${label} ${side}: route=${q.route} out=${side==='buy'?unitsToDecimal(q.amountOut,q.tokenDecimals)+' tokens':lamportsToSol(q.amountOut)+' SOL'} bytes=${size} simErr=${JSON.stringify(sim.value.err)} units=${sim.value.unitsConsumed??'?'}`)
    } catch(e){ console.log(`TRADE ${label} ${side} ERROR: ${e.message}`) }
  }
  try {
    const info = await checkClaimable(connection, mint, payer, 'auto')
    console.log(`CLAIM ${label}: route=${info.route} claimable=${lamportsToSol(info.claimableLamports)} SOL canClaim=${info.canClaim} blocked=${info.claimBlockedReason}`)
    const tx = await buildClaimTransaction(connection, info, payer)
    tx.feePayer = payer; tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash
    const sim = await connection.simulateTransaction(tx)
    console.log(`CLAIMTX ${label}: bytes=${serializedTxSize(tx,payer)} simErr=${JSON.stringify(sim.value.err)} units=${sim.value.unitsConsumed??'?'}`)
  } catch(e){ console.log(`CLAIM ${label} ERROR: ${e.message}`) }
}
// RPC fallback: first endpoint forced 403 via custom fetch chain test is in rpc.test; here each endpoint answers
for (const ep of RPC_ENDPOINTS) {
  try {
    const r = await fetch(ep, { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({jsonrpc:'2.0',id:1,method:'getHealth'}) })
    console.log(`RPC ${ep.split('?')[0]} status=${r.status} body=${(await r.text()).slice(0,80)}`)
  } catch(e){ console.log(`RPC ${ep} ERROR ${e.message}`) }
}
