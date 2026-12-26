import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'

const envelope = z.object({ subject: z.string().uuid(), expires: z.number(), request: z.unknown() })

function signature(purpose: 'mcp' | 'studio', body: string) {
  const secret = process.env.AUTH_SECRET
  return secret ? createHmac('sha256', secret).update(`canfly-consent:${purpose}:${body}`).digest() : null
}

export function signOAuthConsent(purpose: 'mcp' | 'studio', subject: string, request: unknown) {
  const body = Buffer.from(JSON.stringify({ subject, request, expires: Date.now() + 600_000 })).toString('base64url')
  const signed = signature(purpose, body)
  return signed ? `${body}.${signed.toString('base64url')}` : null
}

export function verifyOAuthConsent(purpose: 'mcp' | 'studio', subject: string, token: unknown) {
  if (typeof token !== 'string' || token.length > 32_768 || !/^[\w-]+\.[\w-]{43}$/.test(token)) return null
  const [body, digest] = token.split('.')
  const expected = signature(purpose, body)
  const provided = Buffer.from(digest, 'base64url')
  if (!expected || expected.length !== provided.length || !timingSafeEqual(expected, provided)) return null
  try {
    const parsed = envelope.safeParse(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')))
    if (!parsed.success || parsed.data.subject !== subject || parsed.data.expires <= Date.now()) return null
    return parsed.data.request
  } catch {
    return null
  }
}
