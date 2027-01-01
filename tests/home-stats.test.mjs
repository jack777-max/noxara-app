import assert from 'node:assert'
import { computeHomeStats } from '../src/lib/homeStats.ts'
const coin=(route,vol,tx)=>({mint:route+vol,name:'x',symbol:'X',route,wallet:'',deployedAt:null,market:vol===null?null:{volume24hUsd:vol,txns24h:tx}})
const s=computeHomeStats([coin('pump',100,10),coin('meteora',100,5)])
assert.equal(s.launched,2);assert.equal(s.volume24hUsd,200);assert.equal(s.trades24h,15)
assert.ok(Math.abs(s.earnedByCreatorsUsd-(0.3+2.088))<1e-9)
assert.equal(s.totalVolumeUsd,null);assert.equal(s.traders,null)
const partial=computeHomeStats([coin('pump',100,10),coin('meteora',null,null)])
assert.equal(partial.volume24hUsd,null);assert.equal(partial.launched,2)
console.log('home stats tests passed')
