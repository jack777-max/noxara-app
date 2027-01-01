import type { LaunchForm } from './types'

export async function uploadMetadata(form: LaunchForm, image: File, banner?: File | null): Promise<string> {
  const body = new FormData()
  body.append('image', image)
  if (banner) body.append('banner', banner)
  body.append('name', form.name)
  body.append('symbol', form.symbol.toUpperCase())
  body.append('description', form.description)
  body.append('website', form.website)
  body.append('twitter', form.twitter)
  body.append('telegram', form.telegram)

  const response = await fetch('/api/metadata', { method: 'POST', body })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(data.error || 'Image upload failed. Try a smaller image under 5 MB, or paste a metadata URI in Advanced.')
  }
  if (!data.uri) throw new Error('Metadata upload returned no URI.')
  return data.uri
}
