import assert from 'node:assert/strict'
import { parseSolAmount, simulationErrorText } from '../src/lib/deploy.ts'
import { humanizeRpcError } from '../src/lib/rpc.ts'
assert.equal(parseSolAmount('1,2'), 1.2)
assert.equal(parseSolAmount('0.5'), 0.5)
assert.equal(parseSolAmount(''), 0)
assert.ok(Number.isNaN(parseSolAmount('abc')))
const simText = simulationErrorText('pump.fun create token', { InstructionError: [0, 'Custom'] }, ['Program log: x'])
assert.ok(!/json|Program log|InstructionError/.test(simText), simText)
assert.match(humanizeRpcError(new Error('Trade simulation failed: {"err":1} Program log: y')), /Simulation did not pass/)
assert.ok(!/jsonrpc/.test(humanizeRpcError(new Error('{"jsonrpc":"2.0","error":{"code":403}}'))))
console.log('audit tests passed')
