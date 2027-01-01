import assert from 'node:assert/strict'
import BN from 'bn.js'
import { parseDecimalToUnits, unitsToDecimal } from '../src/lib/trade.ts'
assert.equal(parseDecimalToUnits('0.01',9).toString(),'10000000')
assert.equal(parseDecimalToUnits('1,2',9).toString(),'1200000000')
assert.equal(parseDecimalToUnits('10',6).toString(),'10000000')
assert.throws(()=>parseDecimalToUnits('0',9))
assert.throws(()=>parseDecimalToUnits('abc',9))
assert.equal(unitsToDecimal(new BN('150520876621'),6),'150520.876621')
assert.equal(unitsToDecimal(new BN('10000000'),9),'0.01')
console.log('trade tests passed')
