import { ed25519 } from '@noble/curves/ed25519.js'
import { sha512 } from '@noble/hashes/sha2.js'
import { PublicKey } from '@solana/web3.js'

export interface MintSigner {
  publicKey: PublicKey
  sign: (message: Uint8Array) => Uint8Array
}

const L = 7237005577332262213973186563042994240857116359379907606001950938285454250989n

function bytesToBigIntLE(bytes: Uint8Array): bigint {
  let n = 0n
  for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i])
  return n
}
function bigIntToBytesLE(n: bigint, length = 32): Uint8Array {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) { out[i] = Number(n & 255n); n >>= 8n }
  return out
}
function hashToScalar(parts: Uint8Array[]): bigint {
  const total = parts.reduce((a, p) => a + p.length, 0)
  const buf = new Uint8Array(total)
  let off = 0
  for (const p of parts) { buf.set(p, off); off += p.length }
  return bytesToBigIntLE(sha512(buf)) % L
}

/** Signer for a vanity mint found by incremental scalar search.
 *  Secret scalar and nonce prefix live only in tab memory, never sent anywhere. */
export function signerFromScalar(address: string, scalarBytes: Uint8Array, noncePrefix: Uint8Array): MintSigner {
  const publicKey = new PublicKey(address)
  const a = bytesToBigIntLE(scalarBytes) % L
  const pubBytes = publicKey.toBytes()
  return {
    publicKey,
    sign(message: Uint8Array): Uint8Array {
      const r = hashToScalar([noncePrefix, message])
      const R = ed25519.Point.BASE.multiply(r).toBytes()
      const k = hashToScalar([R, pubBytes, message])
      const S = (r + k * a) % L
      const sig = new Uint8Array(64)
      sig.set(R, 0)
      sig.set(bigIntToBytesLE(S), 32)
      return sig
    },
  }
}

export function signerFromSeed(address: string, seed: Uint8Array): MintSigner {
  return {
    publicKey: new PublicKey(address),
    sign: (message: Uint8Array) => ed25519.sign(message, seed),
  }
}
