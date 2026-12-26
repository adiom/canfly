import { apiHandler } from '@/lib/api-handler'
import { oauthError, oauthJson, readOAuthBody } from '@/lib/server/mcp-oauth-http'
import { checkRateLimit, rateLimitNetworkSubject, rateLimitResponse } from '@/lib/server/rate-limit'
import { exchangeStudioToken, revokeStudioToken, studioOAuthConfig } from '@/lib/server/studio-oauth'
import { studioRevokeSchema, studioTokenSchema } from '@/lib/schemas/studio-oauth'

export function studioOAuthPost(operation: 'token' | 'revoke') {
  return apiHandler(async (request: Request) => {
    try {
      if (!studioOAuthConfig()) return oauthError('not_found', undefined, 404)
      const limited = await checkRateLimit({
        bucket: `studio-oauth-${operation}`, subject: rateLimitNetworkSubject(request.headers) ?? 'shared',
        limit: 60, windowSeconds: 60,
      })
      if (!limited.allowed) return rateLimitResponse(limited)
      const body = await readOAuthBody(request)
      if (operation === 'revoke') {
        const parsed = studioRevokeSchema.safeParse(body)
        if (!parsed.success) return oauthError('invalid_request')
        await revokeStudioToken(parsed.data.token)
        return oauthJson({ ok: true })
      }
      const parsed = studioTokenSchema.safeParse(body)
      if (!parsed.success) return oauthError('invalid_request')
      const token = await exchangeStudioToken(parsed.data)
      return token ? oauthJson(token) : oauthError('invalid_grant')
    } catch {
      return oauthError('server_error', undefined, 500)
    }
  })
}
