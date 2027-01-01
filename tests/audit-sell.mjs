import { Connection, PublicKey } from '@solana/web3.js'
import { quoteTrade, buildTradeTransaction, unitsToDecimal } from '../src/lib/trade.ts'
import { serializedTxSize } from '../src/lib/deploy.ts'
import { RPC_ENDPOINTS, rpcFetch } from '../src/lib/rpc.ts'
const connection = new Connection(RPC_ENDPOINTS[0], { commitment:'confirmed', fetch: rpcFetch, disableRetryOnRateLimit:true })
for (const [label, mintText] of [['pump active','GjeZxGPSa53ReRkbQumToTcVJbWW51hWrgewrXWRpump'],['meteora Snape','3bswDrY5nzwsy7RPCGWsVg2eWfZ1wNtmUMRbC6vAqeqX']]) {
  const mint = new PublicKey(mintText)
  const largest = await connection.getTokenLargestAccounts(mint)
  let done=false
  for (const acct of largest.value.slice(0,12)) {
    const info = await connection.getParsedAccountInfo(acct.address)
    const owner = info.value?.data?.parsed?.info?.owner
    if (!owner) continue
    try {
      const q = await quoteTrade(connection, mintText, 'sell', '10', 5)
      const tx = await buildTradeTransaction(connection, q, new PublicKey(owner))
      tx.feePayer = new PublicKey(owner); tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash
      const sim = await connection.simulateTransaction(tx)
      console.log(`SELL ${label} holder=${owner} route=${q.route} out=${unitsToDecimal(q.amountOut,9)} SOL bytes=${serializedTxSize(tx,new PublicKey(owner))} simErr=${JSON.stringify(sim.value.err)} units=${sim.value.unitsConsumed??'?'}`)
      if(!sim.value.err){done=true;break}
    } catch(e){ console.log(`SELL ${label} holder=${owner} error=${e.message}`) }
  }
  if(!done) console.log(`SELL ${label}: no holder simulation succeeded`)
}
