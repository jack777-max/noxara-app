import type { Connection } from '@solana/web3.js'

// Public Solana RPC endpoints that answered browser-origin requests in live
// tests on 1 Jan 2027. api.mainnet-beta.solana.com is intentionally absent:
// it returns HTTP 403 "Access forbidden" to browser dApps, which is the
// error Nas hit while test deploying. No paid keys are used. LeoRPC's FREE
// shared key is its documented public key, not a private credential.
export const RPC_ENDPOINTS = [
  'https://solana-rpc.publicnode.com',
  'https://solana-mainnet.gateway.tatum.io',
  'https://solana.dad',
  'https://solana.leorpc.com/?api_key=FREE',
]

export const RPC_WS_ENDPOINT = 'wss://solana-rpc.publicnode.com'

const RETRYABLE_CODES = new Set([
  -32602, // indexed requests require a token (PublicNode GPA)
  -32603, // internal error, seen intermittently on shared endpoints
  -32005, // rate limit exceeded
  -32029, // too many requests
  -32053, // method not on this plan (archive)
  -32060, // method not on this plan (heavy reads)
  -32401, // api key required
  -16401, // paid plans only (Tatum gateway)
])

const RETRYABLE_MESSAGE =
  /access forbidden|forbidden|rate limit|too many requests|paid plan|personal token|api key|not on this plan|not available on free|upgrade your|too many accounts/i

export function isRetryableRpcResponse(status: number, bodyText: string, method?: string): boolean {
  if (status === 403 || status === 408 || status === 425 || status === 429 || status >= 500) return true
  if (!bodyText) return status !== 200
  try {
    const parsed = JSON.parse(bodyText) as unknown
    const items = Array.isArray(parsed) ? parsed : [parsed]
    return items.some(item => {
      const entry = item as {
        error?: { code?: number; message?: string }
        result?: { value?: { err?: unknown } }
      } | null
      // A lagging endpoint can answer BlockhashNotFound for a blockhash
      // that is valid network wide. Seen live 2 Jan 2027 on PublicNode:
      // its own fresh blockhash simulated as BlockhashNotFound there,
      // clean on other endpoints. The signed claim then died at
      // preflight and never broadcast. Retry the same request on the
      // next endpoint. Re-sending the same signed transaction is safe,
      // the signature is identical.
      if (method === 'simulateTransaction' && entry?.result?.value?.err === 'BlockhashNotFound') return true
      const error = entry?.error
      if (!error) return false
      if (method === 'sendTransaction'
        && typeof error.message === 'string' && /blockhash not found/i.test(error.message)) return true
      if (typeof error.code === 'number' && RETRYABLE_CODES.has(error.code)) return true
      return typeof error.message === 'string' && RETRYABLE_MESSAGE.test(error.message)
    })
  } catch {
    // Non-JSON body from an RPC endpoint is a transport failure, try next.
    return true
  }
}

function rpcMethodOf(init?: { body?: unknown }): string | undefined {
  try {
    if (typeof init?.body !== 'string') return undefined
    const parsed = JSON.parse(init.body) as { method?: unknown } | Array<{ method?: unknown }>
    const first = Array.isArray(parsed) ? parsed[0] : parsed
    return typeof first?.method === 'string' ? first.method : undefined
  } catch { return undefined }
}

type FetchInput = Parameters<typeof fetch>[0]
type FetchInit = Parameters<typeof fetch>[1]

// Custom fetch for web3.js Connection config. Every JSON-RPC call walks the
// endpoint list until one answers. A 403, 429, 5xx, timeout, or plan-gated
// method error moves to the next endpoint instead of surfacing to the user.
// Legitimate on-chain errors (for example a simulation revert) are returned
// untouched.
export function rpcFetch(info: FetchInput, init?: FetchInit): Promise<Response> {
  void info
  const custom = typeof import.meta !== 'undefined'
    ? (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_SOLANA_RPC_URL
    : undefined
  const endpoints = custom ? [custom, ...RPC_ENDPOINTS.filter(e => e !== custom)] : RPC_ENDPOINTS
  return (async () => {
    let lastError: unknown = null
    let lastResponse: Response | null = null
    for (const endpoint of endpoints) {
      try {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 15_000)
        let response: Response
        try {
          response = await fetch(endpoint, { ...init, signal: controller.signal })
        } finally {
          clearTimeout(timer)
        }
        const text = await response.clone().text().catch(() => '')
        if (!isRetryableRpcResponse(response.status, text, rpcMethodOf(init))) return response
        lastResponse = response
      } catch (error) {
        lastError = error
      }
    }
    if (lastResponse) return lastResponse
    throw lastError instanceof Error ? lastError : new Error('All Solana RPC endpoints are unreachable right now.')
  })()
}

export function humanizeRpcError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/user rejected|rejected the request|denied/i.test(message)) {
    return 'Wallet signature was rejected. Nothing was sent.'
  }
  if (
    /403|forbidden|429|rate limit|too many requests|failed to fetch|network|timeout|timed out|abort|unreachable|paid plan|personal token|not on this plan|access forbidden/i.test(message)
  ) {
    return 'The Solana network is busy right now and did not answer. Wait a few seconds, then tap again. If you already signed in your wallet, check wallet activity first so you do not send twice.'
  }
  if (/transaction too large/i.test(message)) {
    return 'That transaction was too large to send in one piece. Refresh the page and try again, the deploy now splits into smaller steps automatically. Nothing was sent.'
  }
  if (/blockhash not found|block height exceeded/i.test(message)) {
    return 'The transaction expired before it landed. Tap again to rebuild it with a fresh blockhash.'
  }
  if (/insufficient|Attempt to debit an account but found no record/i.test(message)) {
    return 'The connected wallet does not have enough SOL for this. Top up SOL for the buy amount plus gas, then try again.'
  }
  if (/simulation (failed|did not pass)/i.test(message)) {
    return 'Simulation did not pass, so nothing was sent. Check the amount, the token CA, and your wallet SOL balance, then try again.'
  }
  // Strip raw JSON-RPC payloads and program logs if any slipped through.
  if (/jsonrpc|^\s*\{|Program log:|custom program error/i.test(message)) {
    return 'The Solana network returned an error. Wait a few seconds, then tap again. If you already signed in your wallet, check wallet activity first so you do not send twice.'
  }
  return message
}

// Polling confirmation. connection.confirmTransaction depends on a websocket
// subscription, which shared public endpoints do not reliably serve. Polling
// getSignatureStatuses through the same fallback fetch is dependable.
export async function confirmSignature(
  connection: Connection,
  signature: string,
  lastValidBlockHeight: number,
): Promise<void> {
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    const statuses = await connection.getSignatureStatuses([signature], { searchTransactionHistory: true })
    const status = statuses.value[0]
    if (status?.err) {
      throw new Error('Transaction failed on chain. Check the signature in your wallet activity before retrying, so you do not send twice.')
    }
    if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') return
    const height = await connection.getBlockHeight('confirmed').catch(() => null)
    if (height !== null && height > lastValidBlockHeight) {
      // One last status read before declaring expiry, the tx may have landed
      // in the same window.
      const final = await connection.getSignatureStatuses([signature], { searchTransactionHistory: true })
      const finalStatus = final.value[0]
      if (finalStatus && !finalStatus.err) return
      throw new Error('block height exceeded')
    }
    await new Promise(resolve => setTimeout(resolve, 1_500))
  }
  throw new Error('Confirmation timed out. Check the signature in your wallet activity before retrying.')
}
