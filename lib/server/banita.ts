import { z } from 'zod'

const endpoint = 'https://banita.canfly.org/v1/images/generations'
const imageResponse = z.object({ data: z.tuple([z.object({ url: z.string().url().max(2000) })]) })

export async function generateBanitaPortrait(
  prompt: string,
  apiKey: string,
  request: typeof fetch = fetch,
): Promise<{ status: 'ready'; imageUrl: string } | { status: 'failed' | 'unknown'; imageUrl: null }> {
  try {
    const response = await request(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ prompt, n: 1, response_format: 'url' }),
      signal: AbortSignal.timeout(65_000),
      redirect: 'error',
      cache: 'no-store',
    })
    if (!response.ok) {
      return { status: [401, 403, 429].includes(response.status) ? 'failed' : 'unknown', imageUrl: null }
    }
    const parsed = imageResponse.safeParse(await response.json())
    if (parsed.success) {
      const url = new URL(parsed.data.data[0].url)
      if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        /^[a-z0-9-]+\.public\.blob\.vercel-storage\.com$/.test(url.hostname)) {
        return { status: 'ready', imageUrl: url.href }
      }
    }
  } catch {
    return { status: 'unknown', imageUrl: null }
  }
  return { status: 'unknown', imageUrl: null }
}
