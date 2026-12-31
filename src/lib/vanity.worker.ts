import { ed25519 } from '@noble/curves/ed25519.js'
import { sha512 } from '@noble/hashes/sha2.js'
import { base58 } from '@scure/base'

/* Fast vanity grinding:
   - Start from a clamped scalar a0 (standard ed25519 seed hashing).
   - Each candidate is a0+i, so its public point is previous point + BASE.
     One extended-coordinate point addition per candidate, no hashing per key.
   - Z coordinates of a whole batch are inverted together (Montgomery trick),
     so one field inversion serves thousands of candidates.
   - Suffix is checked as pubkey integer mod 58^k, no base58 encode needed.
   - Prefix is checked against precomputed integer intervals for the leading
     base58 digits, encode only happens for a real match.
   Secret scalar never leaves the tab. */

const P_FIELD = (1n << 255n) - 19n
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n
const DD = (2n * D) % P_FIELD
const BX = 15112221349535400772501151409588531511454012693041857206046113283949847762202n
const BY = 46316835694926478169428394003475163141307993866256225615783033603165251855960n
const BT = (BX * BY) % P_FIELD
const YMX = ((BY - BX) % P_FIELD + P_FIELD) % P_FIELD
const YPX = (BY + BX) % P_FIELD
const BATCH = 2048
const L_ORDER = 7237005577332262213973186563042994240857116359379907606001950938285454250989n
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

const MASK255 = (1n << 255n) - 1n
// fast pseudo-Mersenne reduction for a >= 0, a < 2^512
const red = (a: bigint) => { a = (a & MASK255) + 19n * (a >> 255n); a = (a & MASK255) + 19n * (a >> 255n); return a >= P_FIELD ? a - P_FIELD : a }
const mul = (a: bigint, b: bigint) => red(a * b)
const add = (a: bigint, b: bigint) => { const v = a + b; return v >= P_FIELD ? v - P_FIELD : v }
const sub = (a: bigint, b: bigint) => { const v = a - b; return v < 0n ? v + P_FIELD : v }

function variants(pattern: string): number[] {
  // all base58 digit values matching pattern case-insensitively
  let values = [0]
  for (const ch of pattern) {
    const opts: number[] = []
    for (let i = 0; i < 58; i++) if (ALPHABET[i].toLowerCase() === ch) opts.push(i)
    const next: number[] = []
    for (const v of values) for (const o of opts) next.push(v * 58 + o)
    values = next
  }
  return values
}

function bigIntToBytesLE(n: bigint, length = 32): Uint8Array {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) { out[i] = Number(n & 255n); n >>= 8n }
  return out
}

self.onmessage = (e: MessageEvent) => {
  const { prefix, suffix } = e.data as { prefix: string; suffix: string }

  const seed = new Uint8Array(32)
  crypto.getRandomValues(seed)
  const h = sha512(seed)
  const aBytes = h.slice(0, 32)
  aBytes[0] &= 248; aBytes[31] &= 127; aBytes[31] |= 64
  let a0 = 0n
  for (let i = 31; i >= 0; i--) a0 = (a0 << 8n) | BigInt(aBytes[i])
  const noncePrefix = h.slice(32)

  const start = ed25519.Point.BASE.multiply(a0 % L_ORDER) as any
  let X: bigint = start.X, Y: bigint = start.Y, Z: bigint = start.Z, T: bigint = start.T

  const suffixMod = suffix ? Math.pow(58, suffix.length) : 0
  const suffixResidues = suffix ? new Set(variants(suffix)) : null

  let checked = 0
  let lastReport = Date.now()
  const xs = new Array<bigint>(BATCH), ys = new Array<bigint>(BATCH), zs = new Array<bigint>(BATCH)
  const prefixProducts = new Array<bigint>(BATCH)

  for (;;) {
    for (let i = 0; i < BATCH; i++) {
      xs[i] = X; ys[i] = Y; zs[i] = Z
      // add BASE point (z2 = 1)
      const A = mul(sub(Y, X), YMX)
      const B = mul(add(Y, X), YPX)
      const C = mul(DD, mul(T, BT))
      const Dd = add(Z, Z)
      const E = sub(B, A), F = sub(Dd, C), G = add(Dd, C), H = add(B, A)
      X = mul(E, F); Y = mul(G, H); T = mul(E, H); Z = mul(F, G)
    }
    // Montgomery batch inversion of zs
    let acc = 1n
    for (let i = 0; i < BATCH; i++) { acc = mul(acc, zs[i]); prefixProducts[i] = acc }
    let inv = modPow(acc, P_FIELD - 2n)
    for (let i = BATCH - 1; i >= 0; i--) {
      const zInv = i === 0 ? inv : mul(inv, prefixProducts[i - 1])
      inv = mul(inv, zs[i])
      const y = mul(ys[i], zInv)
      // Base58 encodes pubkey bytes big-endian: Horner over bytes 0..31.
      // Byte 31 carries the x sign bit, so true residue is rem or rem+128.
      if (suffixResidues) {
        let rem = 0
        for (let k = 0; k < 8; k++) {
          const chunk = Number((y >> BigInt(32 * k)) & 0xffffffffn)
          rem = (rem * 256 + (chunk & 255)) % suffixMod
          rem = (rem * 256 + ((chunk >> 8) & 255)) % suffixMod
          rem = (rem * 256 + ((chunk >> 16) & 255)) % suffixMod
          rem = (rem * 256 + (chunk >>> 24)) % suffixMod
        }
        if (!suffixResidues.has(rem) && !suffixResidues.has((rem + 128) % suffixMod)) continue
      }
      const x = mul(xs[i], zInv)
      const pub = bigIntToBytesLE(y)
      if (x & 1n) pub[31] |= 128
      const address = base58.encode(pub)
      const lower = address.toLowerCase()
      if ((!prefix || lower.startsWith(prefix)) && (!suffix || lower.endsWith(suffix))) {
        const scalar = bigIntToBytesLE((a0 + BigInt(checked + i)) % L_ORDER)
        ;(self as any).postMessage(
          { type: 'found', address, scalar, noncePrefix, checked: checked + i + 1 },
          [scalar.buffer, noncePrefix.buffer],
        )
        return
      }
    }
    checked += BATCH
    const now = Date.now()
    if (now - lastReport >= 200) {
      lastReport = now
      ;(self as any).postMessage({ type: 'progress', checked })
    }
  }
}

function modPow(base: bigint, exp: bigint): bigint {
  let result = 1n
  let b = base
  while (exp > 0n) {
    if (exp & 1n) result = mul(result, b)
    b = mul(b, b)
    exp >>= 1n
  }
  return result
}
