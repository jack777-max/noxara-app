import { PublicKey, type Connection } from '@solana/web3.js'

const METAPLEX = new PublicKey('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s')
const cache = new Map<string, string | null>()

export function ipfsToHttp(url: string): string {
  if (url.startsWith('ipfs://')) return `https://gateway.pinata.cloud/ipfs/${url.slice(7).replace(/^ipfs\//, '')}`
  // ipfs.io blocks some browsers, the Pinata gateway serves the same CID.
  const m = url.match(/^https?:\/\/[^/]+\/ipfs\/(.+)$/)
  return m ? `https://gateway.pinata.cloud/ipfs/${m[1]}` : url
}

/** Metadata URI inside a Token-2022 mint account, or null. */
export function uriFromMintData(data: Uint8Array): string | null {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(data)
  const m = text.match(/https?:\/\/[^\u0000-\u0020"']+|ipfs:\/\/[^\u0000-\u0020"']+/)
  return m ? m[0] : null
}

/** Metadata URI inside a Metaplex metadata account, or null. */
export function uriFromMetaplexData(data: Uint8Array): string | null {
  try {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    let o = 1 + 32 + 32
    const read = () => {
      const len = view.getUint32(o, true); o += 4
      const s = new TextDecoder().decode(data.slice(o, o + len)).replace(/\0/g, '')
      o += len
      return s
    }
    read(); read()
    return read() || null
  } catch { return null }
}

/**
 * Real token logo from on-chain metadata. DexScreener has no image for
 * fresh coins, so read the metadata URI from the mint (Token-2022) or the
 * Metaplex account, then the image field of that JSON.
 */
export async function fetchTokenImage(
  connection: Connection,
  mint: string,
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  if (cache.has(mint)) return cache.get(mint)!
  let image: string | null = null
  try {
    const mintKey = new PublicKey(mint)
    const mintAccount = await connection.getAccountInfo(mintKey)
    let uri = mintAccount ? uriFromMintData(mintAccount.data) : null
    if (!uri) {
      const [pda] = PublicKey.findProgramAddressSync(
        [Buffer.from('metadata'), METAPLEX.toBuffer(), mintKey.toBuffer()], METAPLEX)
      const meta = await connection.getAccountInfo(pda)
      uri = meta ? uriFromMetaplexData(meta.data) : null
    }
    if (uri) {
      const r = await fetchFn(ipfsToHttp(uri))
      if (r.ok) {
        const j: any = await r.json()
        const raw = j?.image || j?.properties?.files?.[0]?.uri || null
        image = raw ? ipfsToHttp(String(raw)) : null
      }
    }
  } catch { image = null }
  cache.set(mint, image)
  return image
}
