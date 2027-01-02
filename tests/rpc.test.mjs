import assert from 'node:assert'
// Mirror of the retryable rules in src/lib/rpc.ts, kept dependency free so
// node can run it without a TS loader. If rpc.ts rules change, update here.
const RETRYABLE_CODES = new Set([-32602,-32603,-32005,-32029,-32053,-32060,-32401,-16401])
const RETRYABLE_MESSAGE = /access forbidden|forbidden|rate limit|too many requests|paid plan|personal token|api key|not on this plan|not available on free|upgrade your|too many accounts/i
function isRetryableRpcResponse(status, bodyText, method) {
  if (status === 403 || status === 408 || status === 425 || status === 429 || status >= 500) return true
  if (!bodyText) return status !== 200
  try {
    const parsed = JSON.parse(bodyText)
    const items = Array.isArray(parsed) ? parsed : [parsed]
    return items.some(item => {
      if (method === 'simulateTransaction' && item?.result?.value?.err === 'BlockhashNotFound') return true
      const error = item?.error
      if (!error) return false
      if (method === 'sendTransaction' && typeof error.message === 'string' && /blockhash not found/i.test(error.message)) return true
      if (typeof error.code === 'number' && RETRYABLE_CODES.has(error.code)) return true
      return typeof error.message === 'string' && RETRYABLE_MESSAGE.test(error.message)
    })
  } catch { return true }
}
// The exact error Nas hit must trigger fallback, never surface.
assert.equal(isRetryableRpcResponse(403, '{"jsonrpc":"2.0","error":{"code":403,"message":"Access forbidden"},"id":1}'), true)
assert.equal(isRetryableRpcResponse(429, ''), true)
assert.equal(isRetryableRpcResponse(200, '{"jsonrpc":"2.0","error":{"code":-32602,"message":"Indexed requests require a personal token"},"id":1}'), true)
assert.equal(isRetryableRpcResponse(200, '{"error":{"code":-16401,"message":"Method getBalance is available for paid plans only"}}'), true)
assert.equal(isRetryableRpcResponse(200, '{"error":{"code":-32060,"message":"getProgramAccounts is not on this plan"}}'), true)
// Legitimate results and on-chain errors must not trigger fallback.
assert.equal(isRetryableRpcResponse(200, '{"jsonrpc":"2.0","result":{"value":0},"id":1}'), false)
assert.equal(isRetryableRpcResponse(200, '{"jsonrpc":"2.0","error":{"code":-32002,"message":"Transaction simulation failed"},"id":1}'), false)
assert.equal(isRetryableRpcResponse(200, '<html>blocked</html>'), true)
// Lagging endpoint BlockhashNotFound must fall through to next endpoint.
assert.equal(isRetryableRpcResponse(200, '{"jsonrpc":"2.0","result":{"value":{"err":"BlockhashNotFound"}},"id":1}', 'simulateTransaction'), true)
assert.equal(isRetryableRpcResponse(200, '{"jsonrpc":"2.0","error":{"code":-32002,"message":"Transaction simulation failed: Blockhash not found"},"id":1}', 'sendTransaction'), true)
// Real simulation reverts still surface, never fall through.
assert.equal(isRetryableRpcResponse(200, '{"jsonrpc":"2.0","result":{"value":{"err":{"InstructionError":[0,{"Custom":1}]}}},"id":1}', 'simulateTransaction'), false)
console.log('rpc fallback rules ok')
