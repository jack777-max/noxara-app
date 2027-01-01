import assert from 'node:assert/strict'
import { pickBestPair, pairToMarket, chartEmbedUrl, fmtUsd, coinPath, coinUrl, parseCoinPath } from '../src/lib/tokenDetail.ts'
const mint = 'Mint111'
const pairs = [
  { chainId: 'solana', dexId: 'pumpfun', pairAddress: 'P1', baseToken: { address: mint, name: 'A', symbol: 'A' }, liquidity: { usd: 100 }, priceUsd: '0.001', marketCap: 1000 },
  { chainId: 'solana', dexId: 'raydium', pairAddress: 'P2', baseToken: { address: mint, name: 'A', symbol: 'A' }, liquidity: { usd: 900 }, priceUsd: '0.002', fdv: 2000, info: { imageUrl: 'https://x/y.png' } },
  { chainId: 'ethereum', pairAddress: 'P3', baseToken: { address: mint }, liquidity: { usd: 99999 } },
]
assert.equal(pickBestPair(pairs, mint).pairAddress, 'P2')
assert.equal(pickBestPair(null, mint), null)
assert.equal(pickBestPair(pairs, 'Other'), null)
const m = pairToMarket(pairs[1])
assert.equal(m.marketCapUsd, 2000)
assert.equal(m.imageUrl, 'https://x/y.png')
assert.ok(chartEmbedUrl('P2').includes('dexscreener.com/solana/P2?embed=1'))
assert.equal(fmtUsd(null), 'Not available yet')
const nas = '6d6dJ8u55HYT4JZHPD4rtLixRUZ7J6zGfiV4EX5zpump'
assert.equal(coinPath(nas), `/coin/${nas}`)
assert.equal(coinUrl(nas), `https://noxasol.fun/coin/${nas}`)
assert.equal(parseCoinPath(`/coin/${nas}`), nas)
assert.equal(parseCoinPath(`/coin/${nas}/`), nas)
assert.equal(parseCoinPath('/'), null)
assert.equal(parseCoinPath('/coin/not-a-mint'), null)
assert.equal(parseCoinPath(`/coin/${nas}/extra`), null)
console.log('token detail tests passed')
