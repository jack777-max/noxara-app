export const config = { runtime: 'edge' }

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

const UPLOAD_ERROR = 'Image upload failed. Try a smaller image under 5 MB, or paste a metadata URI in Advanced.'

function gatewayUri(uri: string) {
  // ipfs.io blocks some regions, the Pinata gateway serves the same CID.
  return uri.replace('https://ipfs.io/ipfs/', 'https://gateway.pinata.cloud/ipfs/')
}

async function uploadViaPinata(jwt: string, form: FormData, image: File) {
  const pinFile = new FormData()
  pinFile.append('file', image)
  pinFile.append('pinataMetadata', JSON.stringify({ name: `noxara-${Date.now()}-${image.name}` }))
  const fileRes = await fetch('https://api.pinata.cloud/pinning/pinFileToIPFS', {
    method: 'POST', headers: { Authorization: `Bearer ${jwt}` }, body: pinFile,
  })
  const fileData = await fileRes.json().catch(() => ({})) as { IpfsHash?: string }
  if (!fileRes.ok || !fileData.IpfsHash) throw new Error('pinata image')

  const imageUri = `https://gateway.pinata.cloud/ipfs/${fileData.IpfsHash}`
  let bannerUri = ''
  const banner = form.get('banner')
  if (banner instanceof File && banner.size > 0) {
    const pinBanner = new FormData()
    pinBanner.append('file', banner)
    pinBanner.append('pinataMetadata', JSON.stringify({ name: `noxara-banner-${Date.now()}-${banner.name}` }))
    const bannerRes = await fetch('https://api.pinata.cloud/pinning/pinFileToIPFS', {
      method: 'POST', headers: { Authorization: `Bearer ${jwt}` }, body: pinBanner,
    })
    const bannerData = await bannerRes.json().catch(() => ({})) as { IpfsHash?: string }
    if (!bannerRes.ok || !bannerData.IpfsHash) throw new Error('pinata banner')
    bannerUri = `https://gateway.pinata.cloud/ipfs/${bannerData.IpfsHash}`
  }
  const metadata = {
    name: String(form.get('name') || ''),
    symbol: String(form.get('symbol') || ''),
    description: String(form.get('description') || ''),
    image: imageUri,
    ...(bannerUri ? { banner: bannerUri } : {}),
    website: String(form.get('website') || ''),
    twitter: String(form.get('twitter') || ''),
    telegram: String(form.get('telegram') || ''),
    properties: { files: [{ uri: imageUri, type: image.type || 'image/png' }], category: 'image' },
  }
  const jsonRes = await fetch('https://api.pinata.cloud/pinning/pinJSONToIPFS', {
    method: 'POST',
    headers: { Authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
    body: JSON.stringify({ pinataContent: metadata, pinataMetadata: { name: `noxara-${metadata.symbol || 'token'}-metadata` } }),
  })
  const jsonData = await jsonRes.json().catch(() => ({})) as { IpfsHash?: string }
  if (!jsonRes.ok || !jsonData.IpfsHash) throw new Error('pinata metadata')
  return { uri: `https://gateway.pinata.cloud/ipfs/${jsonData.IpfsHash}`, image: imageUri }
}


/** Same upload relay PadHaus uses in production
 * (pogent-upload.vercel.app/api/pin, see padhaus-site app.js
 * uploadFileToRelay). POST one file, get back { cid }. */
async function pinViaRelay(file: File | Blob, filename: string): Promise<string> {
  const body = new FormData()
  body.append('file', file, filename)
  const res = await fetch('https://pogent-upload.vercel.app/api/pin', { method: 'POST', body })
  const data = await res.json().catch(() => ({})) as { cid?: string }
  if (!res.ok || !data.cid) throw new Error('relay upload')
  return data.cid
}

async function uploadViaRelay(form: FormData, image: File) {
  const imageCid = await pinViaRelay(image, image.name || 'logo')
  const imageUri = `https://gateway.pinata.cloud/ipfs/${imageCid}`
  let bannerUri = ''
  const banner = form.get('banner')
  if (banner instanceof File && banner.size > 0) {
    const bannerCid = await pinViaRelay(banner, banner.name || 'banner')
    bannerUri = `https://gateway.pinata.cloud/ipfs/${bannerCid}`
  }
  const website = String(form.get('website') || '')
  const metadata = {
    name: String(form.get('name') || ''),
    symbol: String(form.get('symbol') || ''),
    description: String(form.get('description') || ''),
    image: imageUri,
    ...(bannerUri ? { banner: bannerUri } : {}),
    website,
    ...(website ? { external_url: website } : {}),
    twitter: String(form.get('twitter') || ''),
    telegram: String(form.get('telegram') || ''),
    properties: { files: [{ uri: imageUri, type: image.type || 'image/png' }], category: 'image' },
  }
  const metadataCid = await pinViaRelay(
    new Blob([JSON.stringify(metadata)], { type: 'application/json' }), 'metadata.json',
  )
  return { uri: `https://gateway.pinata.cloud/ipfs/${metadataCid}`, image: imageUri }
}

/** Keyless IPFS metadata upload. The old pump.fun /api/ipfs endpoint is dead
 * (404, verified 1 Jan 2027); pump-api.com serves the same form shape without
 * a key and pins real IPFS metadata readable through public gateways. */
async function uploadKeyless(form: FormData, image: File) {
  const body = new FormData()
  body.append('file', image)
  body.append('name', String(form.get('name') || 'Token'))
  body.append('symbol', String(form.get('symbol') || 'TOKEN'))
  body.append('description', String(form.get('description') || ''))
  body.append('twitter', String(form.get('twitter') || ''))
  body.append('telegram', String(form.get('telegram') || ''))
  body.append('website', String(form.get('website') || ''))
  body.append('showName', 'true')
  const res = await fetch('https://pump-api.com/api/ipfs', { method: 'POST', body })
  const data = await res.json().catch(() => ({})) as {
    metadataUri?: string
    metadata?: { image?: string }
  }
  if (!res.ok || !data.metadataUri) throw new Error('keyless upload')
  return {
    uri: gatewayUri(data.metadataUri),
    image: data.metadata?.image ? gatewayUri(data.metadata.image) : '',
  }
}

export default async function handler(req: Request) {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  const form = await req.formData().catch(() => null)
  if (!form) return json({ error: UPLOAD_ERROR }, 400)
  const image = form.get('image')
  if (!(image instanceof File) || image.size === 0) {
    return json({ error: 'Choose a logo image first, or paste a metadata URI in Advanced.' }, 400)
  }
  if (image.size > 5 * 1024 * 1024) {
    return json({ error: 'Logo image is over 5 MB. Choose a smaller image.' }, 400)
  }
  if (image.type && !image.type.startsWith('image/')) {
    return json({ error: 'Logo must be an image file.' }, 400)
  }
  const banner = form.get('banner')
  if (banner instanceof File && banner.size > 0) {
    if (banner.size > 5 * 1024 * 1024) return json({ error: 'Banner image is over 5 MB. Choose a smaller image.' }, 400)
    if (banner.type && !banner.type.startsWith('image/')) return json({ error: 'Banner must be an image file.' }, 400)
  }
  const name = String(form.get('name') || '').trim()
  const symbol = String(form.get('symbol') || '').trim()
  if (!name || !symbol) return json({ error: 'Token name and ticker are required before upload.' }, 400)
  if (name.length > 32) return json({ error: 'Token name is too long. Keep it at 32 characters or less.' }, 400)
  if (symbol.length > 10) return json({ error: 'Ticker is too long. Keep it at 10 characters or less.' }, 400)
  // Try every upload route in order. One route being down must not block a
  // deploy when another route can pin the same metadata.
  const routes: Array<() => Promise<{ uri: string; image: string }>> = []
  const jwt = process.env.PINATA_JWT
  if (jwt) routes.push(() => uploadViaPinata(jwt, form, image))
  routes.push(() => uploadViaRelay(form, image))
  routes.push(() => uploadKeyless(form, image))
  for (const route of routes) {
    try { return json(await route()) } catch { /* try next route */ }
  }
  return json({ error: UPLOAD_ERROR }, 502)
}
