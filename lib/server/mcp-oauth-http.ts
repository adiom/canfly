import { NextResponse } from 'next/server'
import { readBoundedText } from '@/lib/http-body'

/** OAuth-эндпоинты принимают form-urlencoded (стандарт) и JSON (отладка). */
export async function readOAuthBody(request: Request): Promise<Record<string, unknown> | null> {
  const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()

  try {
    if (contentType !== 'application/x-www-form-urlencoded' && contentType !== 'application/json') return null
    const text = await readBoundedText(request, 32_768)
    if (text === null) return null
    if (contentType === 'application/x-www-form-urlencoded') {
      const entries = [...new URLSearchParams(text)]
      return new Set(entries.map(([key]) => key)).size === entries.length ? Object.fromEntries(entries) : null
    }

    const json: unknown = JSON.parse(text)
    if (json && typeof json === 'object' && !Array.isArray(json)) {
      return json as Record<string, unknown>
    }
  } catch {
    return null
  }

  return null
}

export function oauthError(
  error: string,
  description?: string,
  status = 400,
): NextResponse {
  console.warn(`[mcp-oauth] request rejected error=${error} status=${status}`)
  return NextResponse.json(
    description ? { error, error_description: description } : { error },
    {
      status,
      headers: {
        'Cache-Control': 'no-store',
        Pragma: 'no-cache',
      },
    },
  )
}

export function oauthJson(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
    },
  })
}
