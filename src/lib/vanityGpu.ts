import { ed25519 } from '@noble/curves/ed25519.js'
import { sha512 } from '@noble/hashes/sha2.js'

/* WebGPU vanity grinding. Each thread walks consecutive scalars
   (point += BASE), batch-inverts Z coordinates (Montgomery trick),
   and checks the suffix as pubkey integer mod 58^k without encoding.
   Secret scalar never leaves the tab. */

const THREADS_GPU = 8192
const THREADS_SWIFTSHADER = 4096
const BATCH = 8
const DISPATCHES = 1
const L_ORDER = 7237005577332262213973186563042994240857116359379907606001950938285454250989n
const P_FIELD = (1n << 255n) - 19n
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

const SHADER = /* wgsl */ `
struct Fe { l: array<u32, 16> }
struct Params { suffixModLo: u32, suffixModHi: u32, residueCount: u32, batch: u32, threads: u32, seq: u32, pad0: u32, pad1: u32, residues: array<vec2<u32>, 64>, filterResidues: array<u32, 8> }
@group(0) @binding(0) var<storage, read_write> state: array<Fe>;
@group(0) @binding(1) var<storage, read_write> found: array<atomic<u32>, 4>;
@group(0) @binding(2) var<storage, read> params: Params;
@group(0) @binding(3) var<storage, read_write> scratch: array<Fe>;

fn pLimbs() -> Fe { var r: Fe; r.l[0]=0xffedu; for (var i=1u;i<15u;i++){r.l[i]=0xffffu;} r.l[15]=0x7fffu; return r; }

fn condSubP(a: Fe) -> Fe {
  var r = a;
  for (var iter=0u; iter<2u; iter++) {
    var borrow = 0i;
    var t: Fe;
    let p = pLimbs();
    for (var i=0u;i<16u;i++) {
      let v = i32(r.l[i]) - i32(p.l[i]) - borrow;
      if (v < 0) { t.l[i] = u32(v + 65536); borrow = 1; } else { t.l[i] = u32(v); borrow = 0; }
    }
    if (borrow == 0) { r = t; } else { break; }
  }
  return r;
}

fn feAdd(a: Fe, b: Fe) -> Fe {
  var r: Fe; var carry = 0u;
  for (var i=0u;i<16u;i++) { let v = a.l[i] + b.l[i] + carry; r.l[i] = v & 0xffffu; carry = v >> 16u; }
  if (carry != 0u) { r.l[0] += 38u * carry; var c = r.l[0] >> 16u; r.l[0] &= 0xffffu; var i = 1u; while (c != 0u && i < 16u) { let v = r.l[i] + c; r.l[i] = v & 0xffffu; c = v >> 16u; i++; } }
  return condSubP(r);
}

fn feSub(a: Fe, b: Fe) -> Fe {
  var r: Fe; var borrow = 0i;
  for (var i=0u;i<16u;i++) {
    let v = i32(a.l[i]) - i32(b.l[i]) - borrow;
    if (v < 0) { r.l[i] = u32(v + 65536); borrow = 1; } else { r.l[i] = u32(v); borrow = 0; }
  }
  if (borrow != 0) {
    let p = pLimbs(); var carry = 0u;
    for (var i=0u;i<16u;i++) { let v = r.l[i] + p.l[i] + carry; r.l[i] = v & 0xffffu; carry = v >> 16u; }
  }
  return r;
}

fn feMul(a: Fe, b: Fe) -> Fe {
  var c: array<u32, 32>;
  for (var i=0u;i<16u;i++) {
    for (var j=0u;j<16u;j++) {
      let prod = a.l[i] * b.l[j];
      c[i+j] += prod & 0xffffu;
      c[i+j+1u] += prod >> 16u;
    }
  }
  for (var k=0u;k<31u;k++) { let carry = c[k] >> 16u; c[k] &= 0xffffu; c[k+1u] += carry; }
  var r: Fe;
  for (var k=0u;k<16u;k++) { r.l[k] = c[k] + 38u * c[k+16u]; }
  var carry = 0u;
  for (var k=0u;k<16u;k++) { let v = r.l[k] + carry; r.l[k] = v & 0xffffu; carry = v >> 16u; }
  if (carry != 0u) {
    r.l[0] += 38u * carry;
    var cc = r.l[0] >> 16u; r.l[0] &= 0xffffu; var i = 1u;
    while (cc != 0u && i < 16u) { let v = r.l[i] + cc; r.l[i] = v & 0xffffu; cc = v >> 16u; i++; }
  }
  return condSubP(r);
}

fn feSqr(a: Fe) -> Fe { return feMul(a, a); }
fn feOne() -> Fe { var r: Fe; r.l[0] = 1u; return r; }

// a^(2^255-21) via addition chain for a^(2^k-1) blocks
fn feInv(a: Fe) -> Fe {
  // build a^(2^2-1), a^(2^4-1), a^(2^8-1), a^(2^16-1), a^(2^32-1), a^(2^64-1), a^(2^128-1)
  var x2 = feMul(feSqr(a), a);                       // 2^2-1
  var x4 = x2; for (var i=0u;i<2u;i++){x4=feSqr(x4);} x4 = feMul(x4, x2);
  var x8 = x4; for (var i=0u;i<4u;i++){x8=feSqr(x8);} x8 = feMul(x8, x4);
  var x16 = x8; for (var i=0u;i<8u;i++){x16=feSqr(x16);} x16 = feMul(x16, x8);
  var x32 = x16; for (var i=0u;i<16u;i++){x32=feSqr(x32);} x32 = feMul(x32, x16);
  var x64 = x32; for (var i=0u;i<32u;i++){x64=feSqr(x64);} x64 = feMul(x64, x32);
  var x128 = x64; for (var i=0u;i<64u;i++){x128=feSqr(x128);} x128 = feMul(x128, x64);
  // combine to 2^250-1: 128+64+32+16+8+2
  var t = x128;
  for (var i=0u;i<64u;i++){t=feSqr(t);} t = feMul(t, x64);
  for (var i=0u;i<32u;i++){t=feSqr(t);} t = feMul(t, x32);
  for (var i=0u;i<16u;i++){t=feSqr(t);} t = feMul(t, x16);
  for (var i=0u;i<8u;i++){t=feSqr(t);} t = feMul(t, x8);
  for (var i=0u;i<2u;i++){t=feSqr(t);} t = feMul(t, x2);
  // t = a^(2^250-1); raise to 2^5 -> a^(2^255-32); multiply a^11
  for (var i=0u;i<5u;i++){t=feSqr(t);}
  let a5 = feMul(feSqr(feSqr(a)), a);
  let a11 = feMul(feSqr(a5), a);
  return feMul(t, a11);
}

fn constFe(v: array<u32, 16>) -> Fe { var r: Fe; r.l = v; return r; }

fn ge64(a: vec2<u32>, b: vec2<u32>) -> bool { return a.y > b.y || (a.y == b.y && a.x >= b.x); }
fn sub64(a: vec2<u32>, b: vec2<u32>) -> vec2<u32> {
  let borrow = select(0u, 1u, a.x < b.x);
  return vec2<u32>(a.x - b.x, a.y - b.y - borrow);
}
// (2*a) mod m for a < m, m < 2^36 (58^6). No u64 in WGSL, so rem is vec2.
fn dblMod(a: vec2<u32>, m: vec2<u32>) -> vec2<u32> {
  var r = vec2<u32>(a.x << 1u, (a.y << 1u) | (a.x >> 31u));
  if (ge64(r, m)) { r = sub64(r, m); }
  return r;
}

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let tid = gid.x;
  if (tid >= params.threads) { return; }
  if (atomicLoad(&found[0]) != 0u) { return; }
  let base = tid * 4u;
  var X = state[base]; var Y = state[base+1u]; var Z = state[base+2u]; var T = state[base+3u];

  // BASE point and derived constants, radix 2^16 limbs little endian
  let BX = constFe(array<u32,16>(__BX__));
  let BY = constFe(array<u32,16>(__BY__));
  let BT = constFe(array<u32,16>(__BT__));
  let D2 = constFe(array<u32,16>(__D2__));
  let ymx = feSub(BY, BX);
  let ypx = feAdd(BY, BX);

  let scratchBase = tid * __BATCH__u * 4u;
  for (var i=0u;i<__BATCH__u;i++) {
    scratch[scratchBase + i * 4u] = X; scratch[scratchBase + i * 4u + 1u] = Y; scratch[scratchBase + i * 4u + 2u] = Z;
    let A = feMul(feSub(Y, X), ymx);
    let B = feMul(feAdd(Y, X), ypx);
    let C = feMul(D2, feMul(T, BT));
    let D = feAdd(Z, Z);
    let E = feSub(B, A); let F = feSub(D, C); let G = feAdd(D, C); let H = feAdd(B, A);
    X = feMul(E, F); Y = feMul(G, H); T = feMul(E, H); Z = feMul(F, G);
  }
  state[base] = X; state[base+1u] = Y; state[base+2u] = Z; state[base+3u] = T;

  // Montgomery batch inversion of zs
  var acc = feOne();
  for (var i=0u;i<__BATCH__u;i++) { acc = feMul(acc, scratch[scratchBase + i * 4u + 2u]); scratch[scratchBase + i * 4u + 3u] = acc; }
  var inv = feInv(acc);
  for (var ii=0u;ii<__BATCH__u;ii++) {
    let i = __BATCHM1__u - ii;
    var zInv: Fe;
    if (i == 0u) { zInv = inv; } else { zInv = feMul(inv, scratch[scratchBase + (i - 1u) * 4u + 3u]); }
    inv = feMul(inv, scratch[scratchBase + i * 4u + 2u]);
    let y = feMul(scratch[scratchBase + i * 4u + 1u], zInv);
    // Base58 encodes pubkey bytes big-endian. Horner over bytes 0..31
    // (byte 31 is the top byte of y, carrying the x sign bit).
    let xAffine = feMul(scratch[scratchBase + i * 4u], zInv);
    // rem = pubkey integer mod 58^k, k up to 6 so rem needs 36 bits.
    // Horner by bits: rem = rem*256 + byte, done as 8 doublings mod m.
    let modM = vec2<u32>(params.suffixModLo, params.suffixModHi);
    // Fast u32 filter first for 5-6 chars: mod 58^3 of last 3 chars.
    // Only rare filter passes pay the 64-bit Horner below.
    if (params.pad1 > 0u) {
      var frem = 0u;
      for (var bi=0u;bi<32u;bi++) {
        let limb = y.l[bi / 2u];
        var byteVal = select(limb & 0xffu, limb >> 8u, (bi & 1u) == 1u);
        if (bi == 31u && (xAffine.l[0] & 1u) == 1u) { byteVal += 128u; }
        frem = (frem * 256u + byteVal) % params.pad0;
      }
      var filterPass = false;
      for (var r=0u;r<params.pad1;r++) { if (frem == params.filterResidues[r]) { filterPass = true; } }
      if (!filterPass) { continue; }
    }
    var rem = vec2<u32>(0u, 0u);
    for (var bi=0u;bi<32u;bi++) {
      let limb = y.l[bi / 2u];
      var byteVal = select(limb & 0xffu, limb >> 8u, (bi & 1u) == 1u);
      if (bi == 31u && (xAffine.l[0] & 1u) == 1u) { byteVal += 128u; }
      for (var bit=0u;bit<8u;bit++) {
        rem = dblMod(rem, modM);
        if (((byteVal >> (7u - bit)) & 1u) == 1u) {
          rem.x += 1u;
          if (rem.x == 0u) { rem.y += 1u; }
          if (ge64(rem, modM)) { rem = sub64(rem, modM); }
        }
      }
    }
    for (var r=0u;r<params.residueCount;r++) {
      if (rem.x == params.residues[r].x && rem.y == params.residues[r].y) {
        let prev = atomicCompareExchangeWeak(&found[0], 0u, 1u);
        if (prev.exchanged) { atomicStore(&found[1], tid); atomicStore(&found[2], i); atomicStore(&found[3], params.seq); }
        return;
      }
    }
  }
}
`

function limbsOf(n: bigint): string {
  const parts: string[] = []
  for (let i = 0; i < 16; i++) { parts.push(`${Number(n & 0xffffn)}u`); n >>= 16n }
  return parts.join(',')
}

function shaderSource(): string {
  const BX = 15112221349535400772501151409588531511454012693041857206046113283949847762202n
  const BY = 46316835694926478169428394003475163141307993866256225615783033603165251855960n
  const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n
  return SHADER
    .replace('__BX__', limbsOf(BX))
    .replace('__BY__', limbsOf(BY))
    .replace('__BT__', limbsOf((BX * BY) % P_FIELD))
    .replace('__D2__', limbsOf((2n * D) % P_FIELD))
    .replaceAll('__BATCHM1__', String(BATCH - 1))
    .replaceAll('__BATCH__', String(BATCH))
}

function variants(pattern: string): number[] {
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

export interface GpuSearchResult {
  address: string
  scalar: Uint8Array
  noncePrefix: Uint8Array
  checked: number
  speed: number
}

export type GpuOutcome =
  | { kind: 'found'; result: GpuSearchResult; adapterLabel: string }
  | { kind: 'stopped' }
  | { kind: 'unavailable'; reason: string }

let cachedDevice: any = null
let cachedPipeline: any = null
let cachedAdapterLabel = 'WebGPU'
let devicePromise: Promise<any> | null = null
function getDeviceAndPipeline(): Promise<{ device: any; pipeline: any; adapterLabel: string } | { error: string }> {
  if (!devicePromise) devicePromise = createDeviceAndPipeline()
  return devicePromise
}
async function createDeviceAndPipeline(): Promise<{ device: any; pipeline: any; adapterLabel: string } | { error: string }> {
  if (cachedDevice && cachedPipeline) return { device: cachedDevice, pipeline: cachedPipeline, adapterLabel: cachedAdapterLabel }
  const gpu = (navigator as any).gpu
  if (!gpu) return { error: 'this browser has no WebGPU (navigator.gpu missing)' }
  let adapter: any
  try { adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' }) } catch (e: any) { return { error: `WebGPU adapter request failed: ${e?.message || e}` } }
  if (!adapter) return { error: 'WebGPU present but no GPU adapter was returned' }
  const info = adapter.info || {}
  cachedAdapterLabel = [info.vendor, info.architecture, info.description].filter(Boolean).join(' ') || 'WebGPU adapter'
  let device: any
  try { device = await adapter.requestDevice() } catch (e: any) { return { error: `WebGPU device request failed: ${e?.message || e}` } }
  device.addEventListener('uncapturederror', (e: any) => console.warn('WebGPU uncaptured', e.error?.message))
  const module = device.createShaderModule({ code: shaderSource() })
  const compilation = await module.getCompilationInfo()
  for (const msg of compilation.messages) if (msg.type === 'error') { console.warn('WGSL', msg.message, msg.lineNum); return { error: `WebGPU shader compile failed: ${msg.message}` } }
  device.pushErrorScope('validation')
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'main' } })
  const validationError = await device.popErrorScope()
  if (validationError) { console.warn('WebGPU validation', validationError.message); return { error: `WebGPU shader validation failed: ${validationError.message}` } }
  cachedDevice = device; cachedPipeline = pipeline
  return { device, pipeline, adapterLabel: cachedAdapterLabel }
}

export function warmGpu(): void { void getDeviceAndPipeline().catch(() => null) }

export async function probeGpu(): Promise<{ available: boolean; label: string }> {
  const ready = await getDeviceAndPipeline().catch((e: any) => ({ error: String(e?.message || e) }))
  return 'error' in ready ? { available: false, label: ready.error } : { available: true, label: ready.adapterLabel }
}

export async function gpuAvailable(): Promise<boolean> {
  try {
    const gpu = (navigator as any).gpu
    if (!gpu) return false
    return !!(await gpu.requestAdapter())
  } catch { return false }
}

/** Suffix up to 4 chars on GPU. Nas reported a 6 char search lagging his phone until the app closed, so the search is capped at 4 total vanity characters and each dispatch is small with a frame yield between dispatches. Outcome says found, stopped, or why GPU is unavailable. */
export async function gpuVanitySearch(
  suffix: string,
  onProgress: (checked: number, speed: number) => void,
  isStopped: () => boolean,
): Promise<GpuOutcome> {
  if (suffix.length > 4) return { kind: 'unavailable', reason: 'Vanity search is capped at 4 characters so phones do not lag or close the app' }
  const ready = await getDeviceAndPipeline().catch((e: any) => ({ error: String(e?.message || e) }))
  if ('error' in ready) return { kind: 'unavailable', reason: ready.error }
  const { device, pipeline, adapterLabel } = ready
  const THREADS = /swiftshader/i.test(adapterLabel) ? THREADS_SWIFTSHADER : THREADS_GPU

  const seed = new Uint8Array(32)
  crypto.getRandomValues(seed)
  const h = sha512(seed)
  const aBytes = h.slice(0, 32)
  aBytes[0] &= 248; aBytes[31] &= 127; aBytes[31] |= 64
  let a0 = 0n
  for (let i = 31; i >= 0; i--) a0 = (a0 << 8n) | BigInt(aBytes[i])
  a0 %= L_ORDER
  const noncePrefix = h.slice(32)

  // initial thread points: (a0 + tid*BATCH) * BASE, stepped by BATCH*BASE
  // with fast pseudo-Mersenne field arithmetic
  const MASK255 = (1n << 255n) - 1n
  const red = (a: bigint) => { a = (a & MASK255) + 19n * (a >> 255n); a = (a & MASK255) + 19n * (a >> 255n); return a >= P_FIELD ? a - P_FIELD : a }
  const mul = (a: bigint, b: bigint) => red(a * b)
  const add = (a: bigint, b: bigint) => { const v = a + b; return v >= P_FIELD ? v - P_FIELD : v }
  const sub = (a: bigint, b: bigint) => { const v = a - b; return v < 0n ? v + P_FIELD : v }
  const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n
  const DD = (2n * D) % P_FIELD
  const step = ed25519.Point.BASE.multiply(BigInt(BATCH)) as any
  const sX: bigint = step.X, sY: bigint = step.Y, sZ: bigint = step.Z, sT: bigint = step.T
  const sYmx = sub(sY, sX), sYpx = add(sY, sX)
  const start = ed25519.Point.BASE.multiply(a0) as any
  let X: bigint = start.X, Y: bigint = start.Y, Z: bigint = start.Z, T: bigint = start.T
  const stateData = new Uint32Array(THREADS * 4 * 16)
  const writeFe = (offset: number, v: bigint) => {
    let n = v
    for (let i = 0; i < 16; i++) { stateData[offset + i] = Number(n & 0xffffn); n >>= 16n }
  }
  for (let tid = 0; tid < THREADS; tid++) {
    writeFe(tid * 64, X); writeFe(tid * 64 + 16, Y)
    writeFe(tid * 64 + 32, Z); writeFe(tid * 64 + 48, T)
    const A = mul(sub(Y, X), sYmx), B = mul(add(Y, X), sYpx)
    const C = mul(DD, mul(T, sT)), Dd = mul(add(Z, Z), sZ)
    const E = sub(B, A), F = sub(Dd, C), G = add(Dd, C), H = add(B, A)
    X = mul(E, F); Y = mul(G, H); T = mul(E, H); Z = mul(F, G)
  }

  const stateBuf = device.createBuffer({ size: stateData.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
  device.queue.writeBuffer(stateBuf, 0, stateData)
  const foundBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST })
  const readBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
  const scratchBuf = device.createBuffer({ size: THREADS * BATCH * 4 * 64, usage: GPUBufferUsage.STORAGE })

  const residues = variants(suffix)
  const suffixMod = Math.pow(58, suffix.length)
  const paramsData = new Uint32Array(8 + 128 + 8)
  paramsData[0] = suffixMod >>> 0
  paramsData[1] = Math.floor(suffixMod / 4294967296)
  paramsData[2] = residues.length
  paramsData[3] = BATCH
  paramsData[4] = THREADS
  paramsData[5] = 0
  residues.forEach((r, i) => { paramsData[8 + i * 2] = r >>> 0; paramsData[9 + i * 2] = Math.floor(r / 4294967296) })
  if (suffix.length > 4) {
    const filterResidues = variants(suffix.slice(-3))
    paramsData[6] = Math.pow(58, 3)
    paramsData[7] = filterResidues.length
    filterResidues.forEach((r, i) => { paramsData[8 + 128 + i] = r })
  }
  const paramsBuf = device.createBuffer({ size: paramsData.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
  device.queue.writeBuffer(paramsBuf, 0, paramsData)

  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: stateBuf } },
      { binding: 1, resource: { buffer: foundBuf } },
      { binding: 2, resource: { buffer: paramsBuf } },
      { binding: 3, resource: { buffer: scratchBuf } },
    ],
  })
  const cleanup = () => { /* buffers are garbage collected; destroying them breaks device reuse in some drivers */ }

  const perDispatch = THREADS * BATCH
  let checked = 0
  let dispatchesDone = 0
  const started = Date.now()
  for (;;) {
    if (isStopped()) { cleanup(); return { kind: 'stopped' } }
    device.queue.writeBuffer(foundBuf, 0, new Uint32Array(4))
    for (let seq = 0; seq < DISPATCHES; seq++) {
      device.queue.writeBuffer(paramsBuf, 20, new Uint32Array([seq]))
      const encoder = device.createCommandEncoder()
      const pass = encoder.beginComputePass()
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, bindGroup)
      pass.dispatchWorkgroups(THREADS / 256)
      pass.end()
      if (seq === DISPATCHES - 1) encoder.copyBufferToBuffer(foundBuf, 0, readBuf, 0, 16)
      device.queue.submit([encoder.finish()])
    }
    await readBuf.mapAsync(GPUMapMode.READ)
    const found = new Uint32Array(readBuf.getMappedRange().slice(0))
    readBuf.unmap()
    const groupDispatch = dispatchesDone
    dispatchesDone += DISPATCHES
    checked += perDispatch * DISPATCHES
    const elapsed = Math.max(0.001, (Date.now() - started) / 1000)
    onProgress(checked, Math.round(checked / elapsed))
    // Yield a frame between dispatches so the phone UI stays alive and the
    // browser does not kill the tab under sustained GPU load.
    await new Promise(resolve => setTimeout(resolve, 16))
    if (found[0] === 1) {
      // thread tid starts at tid*BATCH and advances BATCH per dispatch
      const offset = BigInt(found[1] * BATCH + (groupDispatch + found[3]) * BATCH + found[2])
      const scalarValue = (a0 + offset) % L_ORDER
      const pub = ed25519.Point.BASE.multiply(scalarValue).toBytes()
      const { base58 } = await import('@scure/base')
      const address = base58.encode(pub)
      if (!address.toLowerCase().endsWith(suffix)) {
        console.warn('GPU candidate failed CPU suffix verify, continuing', address, suffix)
        continue
      }
      const scalar = new Uint8Array(32)
      let n = scalarValue
      for (let i = 0; i < 32; i++) { scalar[i] = Number(n & 255n); n >>= 8n }
      cleanup()
      const foundChecked = (groupDispatch + found[3] + 1) * perDispatch
      return { kind: 'found', adapterLabel, result: { address, scalar, noncePrefix, checked: foundChecked, speed: Math.round(checked / elapsed) } }
    }
  }
}
