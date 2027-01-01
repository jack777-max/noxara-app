import assert from 'node:assert'
import { ipfsToHttp, uriFromMintData, uriFromMetaplexData } from '../src/lib/tokenImage.ts'

assert.equal(ipfsToHttp('ipfs://QmX'), 'https://gateway.pinata.cloud/ipfs/QmX')
assert.equal(ipfsToHttp('https://a.b/c.png'), 'https://a.b/c.png')
const mint = new TextEncoder().encode('\0\0SOLJR\0https://ipfs.io/ipfs/bafkreiabc\0\0')
assert.equal(uriFromMintData(mint), 'https://ipfs.io/ipfs/bafkreiabc')
assert.equal(uriFromMintData(new Uint8Array(10)), null)
// Metaplex: key + update authority + mint, then name, symbol, uri strings
const enc = s => { const b = new TextEncoder().encode(s); const l = new Uint8Array(4); new DataView(l.buffer).setUint32(0, b.length, true); return [...l, ...b] }
const meta = new Uint8Array([4, ...new Uint8Array(64), ...enc('Outbot'), ...enc('BOT'), ...enc('https://gateway.pinata.cloud/ipfs/QmQ')])
assert.equal(uriFromMetaplexData(meta), 'https://gateway.pinata.cloud/ipfs/QmQ')
console.log('token image tests passed')
