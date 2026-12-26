import { NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-handler'
import { readBoundedText } from '@/lib/http-body'
import { editionCreateSchema, editionPatchSchema, releaseCreateSchema, releasePageSchema, releasePatchSchema, uuidSchema } from '@/lib/schemas/release-api'
import { STUDIO_READ_WRITE } from '@/lib/schemas/studio-oauth'
import { checkRateLimit, rateLimitNetworkSubject } from '@/lib/server/rate-limit'
import {
  getApiEdition, getApiRelease, listApiEditions, listApiReleases, mutateApiDraft, ReleaseApiError,
  type DraftMutation,
} from '@/lib/server/release-api'
import { EditionSlugConflict } from '@/lib/server/editions'
import { ReleaseSlugConflict } from '@/lib/server/releases'
import { authenticateStudioToken } from '@/lib/server/studio-oauth'

type Target = 'me' | 'releases' | 'release' | 'editions' | 'edition'
type Mutation = DraftMutation['kind']

function json(body: unknown, status = 200, headers?: HeadersInit) {
  const resultHeaders = new Headers(headers)
  resultHeaders.set('Cache-Control', 'no-store')
  return NextResponse.json(body, { status, headers: resultHeaders })
}

function failure(status: number, code: string, headers?: HeadersInit) {
  return json({ error: { code } }, status, headers ?? (status === 401 ? { 'WWW-Authenticate': 'Bearer realm="canfly-studio"' } : undefined))
}

async function rate(request: Request, mode: 'public' | 'auth' | 'read' | 'write', userId?: string) {
  const subject = userId ?? rateLimitNetworkSubject(request.headers) ?? 'shared'
  const limited = await checkRateLimit({
    bucket: `release-api-v1-${mode}`, subject, limit: mode === 'write' ? 30 : mode === 'auth' ? 240 : 120, windowSeconds: 60,
  })
  return limited.allowed ? null : failure(429, 'rate_limited', { 'Retry-After': String(limited.resetAfter) })
}

function requestId(value: string | undefined) {
  const parsed = uuidSchema.safeParse(value)
  if (!parsed.success) throw new ReleaseApiError(400, 'invalid_id')
  return parsed.data
}

function pageRequest(request: Request) {
  const entries = [...new URL(request.url).searchParams]
  const parsed = releasePageSchema.safeParse(Object.fromEntries(entries))
  if (!parsed.success || new Set(entries.map(([key]) => key)).size !== entries.length) {
    throw new ReleaseApiError(400, 'invalid_pagination')
  }
  return parsed.data
}

async function draftInput(request: Request, kind: Mutation, params: Record<string, string>): Promise<DraftMutation> {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new ReleaseApiError(415, 'json_required')
  }
  const text = await readBoundedText(request, 32_768)
  let body: unknown
  try { body = JSON.parse(text ?? '') } catch { throw new ReleaseApiError(400, 'invalid_body') }

  switch (kind) {
    case 'createRelease': {
      const parsed = releaseCreateSchema.safeParse(body)
      if (parsed.success) return { kind, data: parsed.data }
      break
    }
    case 'patchRelease': {
      const parsed = releasePatchSchema.safeParse(body)
      if (parsed.success) return { kind, releaseId: requestId(params.releaseId), data: parsed.data }
      break
    }
    case 'createEdition': {
      const parsed = editionCreateSchema.safeParse(body)
      if (parsed.success) return { kind, releaseId: requestId(params.releaseId), data: parsed.data }
      break
    }
    case 'patchEdition': {
      const parsed = editionPatchSchema.safeParse(body)
      if (parsed.success) return { kind, releaseId: requestId(params.releaseId), editionId: requestId(params.editionId), data: parsed.data }
      break
    }
  }
  throw new ReleaseApiError(400, 'invalid_body')
}

export function releaseApiRoute(visibility: 'public' | 'owner', target: Target, mutation?: Mutation) {
  return apiHandler(async (request: Request, { params }: { params: Promise<Record<string, string>> }) => {
    try {
      const limited = await rate(request, visibility === 'public' ? 'public' : 'auth')
      if (limited) return limited
      const token = visibility === 'owner' ? /^Bearer ([^\s]+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] : undefined
      const user = token ? await authenticateStudioToken(token) : null
      if (visibility === 'owner' && !user) return failure(401, 'invalid_token')
      if (user) {
        if (mutation && user.scope !== STUDIO_READ_WRITE) return failure(403, 'insufficient_scope')
        const userLimit = await rate(request, mutation ? 'write' : 'read', user.id)
        if (userLimit) return userLimit
      }

      const identifiers = await params
      if (mutation && token) {
        const input = await draftInput(request, mutation, identifiers)
        const result = await mutateApiDraft(token, input)
        if (input.kind === 'createRelease') return json(result, 201, { Location: `/api/v1/me/releases/${result.id}` })
        if (input.kind === 'createEdition') return json(result, 201, { Location: `/api/v1/me/releases/${input.releaseId}/editions/${result.id}` })
        return json(result)
      }

      const userId = user?.id ?? null
      if (target === 'me' && user) return json({
        id: user.id, handle: user.handle, display_name: user.display_name, scopes: user.scope.split(' '),
      })
      if (target === 'releases') return json(await listApiReleases(userId, pageRequest(request)))
      const result = target === 'edition'
        ? await getApiEdition(requestId(identifiers.editionId), userId, identifiers.releaseId ? requestId(identifiers.releaseId) : null)
        : target === 'editions'
          ? await listApiEditions(requestId(identifiers.releaseId), userId, pageRequest(request))
          : await getApiRelease(requestId(identifiers.releaseId), userId)
      return result ? json(result) : failure(404, 'not_found')
    } catch (error) {
      if (error instanceof ReleaseApiError) return failure(error.status, error.code)
      if (error instanceof ReleaseSlugConflict || error instanceof EditionSlugConflict) return failure(409, 'slug_conflict')
      const constraint = (error as { constraint?: string } | null)?.constraint
      if (constraint === 'releases_slug_key' || constraint === 'editions_slug_key') return failure(409, 'slug_conflict')
      return failure(500, 'internal_error')
    }
  })
}
