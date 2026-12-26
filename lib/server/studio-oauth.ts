import { randomBytes } from 'node:crypto'
import type { PoolClient } from 'pg'
import { dbQueryOne } from '@/lib/db'
import { STUDIO_CLIENT_MARKER } from '@/lib/oauth-clients'
import {
  STUDIO_READ, STUDIO_READ_WRITE, studioAuthorizationSchema, studioRedirectSchema, studioTokenPattern,
  type StudioAuthorization, type StudioTokenRequest,
} from '@/lib/schemas/studio-oauth'
import { hashMcpSecret, logMcpOAuthEvent, mcpOAuthConfig, mcpPkceChallenge } from '@/lib/server/mcp-oauth'

export function studioOAuthConfig() {
  const base = mcpOAuthConfig()
  const redirectUri = studioRedirectSchema.safeParse(process.env.CANFLY_STUDIO_OAUTH_REDIRECT_URI)
  return base && redirectUri.success
    ? { issuer: base.issuer, resource: `${base.issuer}/api/v1`, redirectUri: redirectUri.data }
    : null
}

export function validateStudioAuthorization(input: unknown) {
  const config = studioOAuthConfig()
  const parsed = studioAuthorizationSchema.safeParse(input)
  if (!config || !parsed.success || parsed.data.redirect_uri !== config.redirectUri) return null
  if (parsed.data.resource !== undefined && parsed.data.resource !== config.resource) return null
  return parsed.data
}

export function studioAuthorizationRedirect(request: StudioAuthorization, result: { code: string } | { error: string }) {
  const url = new URL(request.redirect_uri)
  for (const [key, value] of Object.entries(result)) url.searchParams.set(key, value)
  url.searchParams.set('state', request.state)
  const config = studioOAuthConfig()
  if (config) url.searchParams.set('iss', config.issuer)
  return url.toString()
}

export async function issueStudioAuthorizationCode(input: unknown, userId: string) {
  const config = studioOAuthConfig()
  const request = validateStudioAuthorization(input)
  if (!config || !request) return null
  const code = randomBytes(32).toString('base64url')
  const issued = await dbQueryOne<{ client_id: string }>(
    `INSERT INTO mcp_oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, resource, scope)
     SELECT $1, c.id, u.id, $4, $5, $6, $7
     FROM users u CROSS JOIN mcp_oauth_clients c
     WHERE u.id = $2 AND u.public_role = 'author' AND u.is_deleted IS NOT TRUE AND c.client_id_url = $3
     RETURNING client_id`,
    [hashMcpSecret(code), userId, STUDIO_CLIENT_MARKER, request.redirect_uri, request.code_challenge, config.resource, request.scope],
  )
  if (!issued) return null
  await logMcpOAuthEvent('code_issued', { clientId: issued.client_id, userId })
  return code
}

export async function exchangeStudioToken(input: StudioTokenRequest) {
  const config = studioOAuthConfig()
  if (!config || input.redirect_uri !== config.redirectUri || (input.resource && input.resource !== config.resource)) return null
  const token = `cfstudio_${randomBytes(32).toString('base64url')}`
  const grant = await dbQueryOne<{ client_id: string; user_id: string; scope: string }>(
    `WITH consumed AS (
       DELETE FROM mcp_oauth_codes c USING mcp_oauth_clients cl, users u
       WHERE c.client_id = cl.id AND cl.client_id_url = $1 AND c.user_id = u.id
         AND u.public_role = 'author' AND u.is_deleted IS NOT TRUE
         AND c.code_hash = $2 AND c.code_challenge = $3 AND c.redirect_uri = $4
         AND c.resource = $5 AND c.scope IN ($6, $7) AND c.expires_at > NOW()
       RETURNING c.client_id, c.user_id, c.resource, c.scope
     )
     INSERT INTO mcp_oauth_grants (client_id, user_id, resource, scope, access_token_hash, access_expires_at, expires_at)
     SELECT client_id, user_id, resource, scope, $8, NOW() + INTERVAL '15 minutes', NOW() + INTERVAL '15 minutes'
     FROM consumed RETURNING client_id, user_id, scope`,
    [STUDIO_CLIENT_MARKER, hashMcpSecret(input.code), mcpPkceChallenge(input.code_verifier), input.redirect_uri,
      config.resource, STUDIO_READ, STUDIO_READ_WRITE, hashMcpSecret(token)],
  )
  if (!grant) return null
  await logMcpOAuthEvent('token_issued', { clientId: grant.client_id, userId: grant.user_id })
  return { access_token: token, token_type: 'Bearer', expires_in: 900, scope: grant.scope }
}

export interface StudioPrincipal {
  id: string
  display_name: string
  handle: string | null
  scope: string
}

export async function authenticateStudioToken(token: string, client?: PoolClient): Promise<StudioPrincipal | null> {
  const config = studioOAuthConfig()
  if (!config || !studioTokenPattern.test(token)) return null
  const sql = `SELECT u.id, u.display_name, u.handle, g.scope
    FROM mcp_oauth_grants g JOIN users u ON u.id = g.user_id JOIN mcp_oauth_clients c ON c.id = g.client_id
    WHERE c.client_id_url = $1 AND g.access_token_hash = $2 AND g.resource = $3 AND g.scope IN ($4, $5)
      AND g.revoked_at IS NULL AND g.access_expires_at > clock_timestamp() AND g.expires_at > clock_timestamp()
      AND u.public_role = 'author' AND u.is_deleted IS NOT TRUE
    ${client ? 'FOR SHARE OF g, u' : ''}`
  const values = [STUDIO_CLIENT_MARKER, hashMcpSecret(token), config.resource, STUDIO_READ, STUDIO_READ_WRITE]
  return client ? (await client.query<StudioPrincipal>(sql, values)).rows[0] ?? null : dbQueryOne<StudioPrincipal>(sql, values)
}

export async function revokeStudioToken(token: string) {
  const config = studioOAuthConfig()
  if (!config || !studioTokenPattern.test(token)) return
  const revoked = await dbQueryOne<{ client_id: string; user_id: string }>(
    `UPDATE mcp_oauth_grants g SET revoked_at = NOW()
     FROM mcp_oauth_clients c WHERE c.id = g.client_id AND c.client_id_url = $1 AND g.resource = $2
       AND g.access_token_hash = $3 AND g.scope IN ($4, $5) AND g.revoked_at IS NULL
     RETURNING g.client_id, g.user_id`,
    [STUDIO_CLIENT_MARKER, config.resource, hashMcpSecret(token), STUDIO_READ, STUDIO_READ_WRITE],
  )
  if (revoked) await logMcpOAuthEvent('token_revoked', { clientId: revoked.client_id, userId: revoked.user_id })
}
