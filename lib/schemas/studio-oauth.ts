import { z } from 'zod'
import { STUDIO_CLIENT_ID } from '@/lib/oauth-clients'
import { isWellFormedRedirectUri } from '@/lib/schemas/mcp-oauth'

export const STUDIO_READ = 'canfly:studio:read'
export const STUDIO_WRITE = 'canfly:studio:write'
export const STUDIO_READ_WRITE = `${STUDIO_READ} ${STUDIO_WRITE}` as const
export const studioScopeSchema = z.enum([STUDIO_READ, STUDIO_READ_WRITE])
export const studioTokenPattern = /^cfstudio_[a-zA-Z0-9_-]{43}$/
export const studioRedirectSchema = z.string().max(2048).refine(value => {
  if (!isWellFormedRedirectUri(value) || value.includes('#') || /[\s\\]/.test(value)) return false
  const url = new URL(value)
  return !['code', 'state', 'error', 'error_description', 'iss'].some(key => url.searchParams.has(key))
})

const clientFields = {
  client_id: z.literal(STUDIO_CLIENT_ID),
  redirect_uri: studioRedirectSchema,
  resource: z.string().url().max(2048).optional(),
}

export const studioAuthorizationSchema = z.object({
  ...clientFields,
  response_type: z.literal('code'),
  code_challenge: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
  code_challenge_method: z.literal('S256'),
  scope: z.string().max(100).transform(value => value.trim().split(/ +/).sort().join(' ')).pipe(studioScopeSchema),
  state: z.string().min(1).max(2048),
}).strict()

export const studioTokenSchema = z.object({
  ...clientFields,
  grant_type: z.literal('authorization_code'),
  code: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
  code_verifier: z.string().regex(/^[a-zA-Z0-9._~-]{43,128}$/),
}).strict()

export const studioRevokeSchema = z.object({
  client_id: z.literal(STUDIO_CLIENT_ID),
  token: z.string().min(1).max(256),
  token_type_hint: z.literal('access_token').optional(),
}).strict()

export type StudioAuthorization = z.infer<typeof studioAuthorizationSchema>
export type StudioTokenRequest = z.infer<typeof studioTokenSchema>
