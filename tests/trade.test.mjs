import assert from 'node:assert/strict'
import BN from 'bn.js'
import { parseDecimalToUnits, unitsToDecimal, percentAmount, formatAmountInput } from '../src/lib/trade.ts'
assert.equal(parseDecimalToUnits('0.01',9).toString(),'10000000')
assert.equal(parseDecimalToUnits('1,2',9).toString(),'1200000000')
assert.equal(parseDecimalToUnits('10',6).toString(),'10000000')
assert.throws(()=>parseDecimalToUnits('0',9))
assert.throws(()=>parseDecimalToUnits('abc',9))
assert.equal(unitsToDecimal(new BN('150520876621'),6),'150520.876621')
assert.equal(unitsToDecimal(new BN('10000000'),9),'0.01')
assert.equal(percentAmount(2,10),'0.2'.length?0.2:0)
assert.equal(percentAmount(2,50),1)
assert.equal(percentAmount(2,100,0.01),1.99)
assert.equal(percentAmount(0.005,100,0.01),0)
assert.equal(percentAmount(1000000,25),250000)
assert.equal(formatAmountInput(1.9900000001),'1.99')
assert.equal(formatAmountInput(0),'0')
console.log('trade tests passed')
