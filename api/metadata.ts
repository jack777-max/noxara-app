export const config = { runtime: 'edge' }

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

export default async function handler(req: Request) {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  const jwt = process.env.PINATA_JWT
  if (!jwt) return json({ error: 'PINATA_JWT is not set on the server. Add it in Vercel env, or paste a metadata URI manually.' }, 501)

  const form = await req.formData()
  const image = form.get('image')
  if (!(image instanceof File)) return json({ error: 'Image file is required.' }, 400)

  const pinFile = new FormData()
  pinFile.append('file', image)
  pinFile.append('pinataMetadata', JSON.stringify({ name: `noxara-${Date.now()}-${image.name}` }))
  const fileRes = await fetch('https://api.pinata.cloud/pinning/pinFileToIPFS', {
    method: 'POST', headers: { Authorization: `Bearer ${jwt}` }, body: pinFile,
  })
  const fileData = await fileRes.json().catch(() => ({}))
  if (!fileRes.ok || !fileData.IpfsHash) return json({ error: 'Pinata image upload failed.' }, 502)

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
    const bannerData = await bannerRes.json().catch(() => ({}))
    if (!bannerRes.ok || !bannerData.IpfsHash) return json({ error: 'Pinata banner upload failed.' }, 502)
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
  const jsonData = await jsonRes.json().catch(() => ({}))
  if (!jsonRes.ok || !jsonData.IpfsHash) return json({ error: 'Pinata metadata upload failed.' }, 502)

  return json({ uri: `https://gateway.pinata.cloud/ipfs/${jsonData.IpfsHash}`, image: imageUri })
}
