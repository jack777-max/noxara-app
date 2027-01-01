import assert from 'node:assert'
import { buildCoinBoard, fetchBoardMarkets, isGraduated } from '../src/lib/coinBoard.ts'

const coin = (mint, m) => ({
  mint, name: mint, symbol: mint.toUpperCase(), route: 'pump', wallet: 'w', deployedAt: null,
  market: m && {
    name: mint, symbol: mint, imageUrl: null, dexId: m.dex || 'pumpfun', pairAddress: 'p', pairUrl: '',
    priceUsd: 1, priceNative: null, marketCapUsd: m.mcap ?? null, liquidityUsd: null,
    volume24hUsd: m.vol ?? null, priceChange24hPct: m.ch ?? null, txns24h: m.tx ?? null,
    pairCreatedAt: m.created ?? null,
  },
})

const a = coin('aaa', { mcap: 5000, vol: 100, tx: 10, created: 1000 })
const b = coin('bbb', { mcap: 9000, vol: 50, tx: 40, created: 3000 })
const c = coin('ccc', { mcap: 20000, vol: 999, tx: 99, created: 2000, dex: 'pumpswap' })
const d = coin('ddd', null)

const board = buildCoinBoard([a, b, c, d])
assert.equal(board.king.mint, 'bbb', 'king is highest mcap still on curve, graduated excluded')
assert.deepEqual(board.newest.map(x => x.mint), ['bbb', 'ccc', 'aaa', 'ddd'], 'new sorted by pair age')
assert.deepEqual(board.volume.map(x => x.mint), ['ccc', 'aaa', 'bbb'], 'volume sorted by 24h volume, no-data coin excluded')
assert.deepEqual(board.active.map(x => x.mint), ['ccc', 'bbb', 'aaa'], 'active sorted by 24h trades')
assert.equal(isGraduated(c), true)
assert.equal(isGraduated(a), false)

const empty = buildCoinBoard([])
assert.equal(empty.king, null)
assert.deepEqual(empty.newest, [])

let called = ''
const markets = await fetchBoardMarkets(['aaa', 'aaa', 'bbb'], async url => {
  called = url
  return {
    ok: true,
    json: async () => ({
      pairs: [
        { chainId: 'solana', dexId: 'pumpfun', pairAddress: 'p1', baseToken: { address: 'aaa', name: 'A', symbol: 'AAA' }, priceUsd: '0.1', marketCap: 100, volume: { h24: 5 }, priceChange: { h24: 2 }, txns: { h24: { buys: 1, sells: 2 } }, pairCreatedAt: 123 },
        { chainId: 'ethereum', dexId: 'uniswap', pairAddress: 'p2', baseToken: { address: 'bbb', name: 'B', symbol: 'BBB' } },
      ],
    }),
  }
})
assert.ok(called.endsWith('/tokens/aaa,bbb'), 'one call, deduped mints')
assert.equal(markets.get('aaa').txns24h, 3)
assert.equal(markets.get('aaa').pairCreatedAt, 123)
assert.equal(markets.has('bbb'), false, 'non-solana pair ignored')

console.log('coin board tests passed')
