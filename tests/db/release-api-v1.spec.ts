import { randomBytes, randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { dbQuery, dbQueryOne, withTransaction } from '@/lib/db'
import { STUDIO_CLIENT_ID } from '@/lib/oauth-clients'
import { editionFormatSchema } from '@/lib/schemas/studio'
import { STUDIO_READ, STUDIO_READ_WRITE, type StudioTokenRequest } from '@/lib/schemas/studio-oauth'
import { createEdition } from '@/lib/server/editions'
import { MAX_MAGIC_ATTEMPTS, MAX_MAGIC_CODES_PER_NETWORK, storedMagicToken, validateAndConsumeMagicToken } from '@/lib/server/magic-token'
import {
  authenticateMcpOAuthToken, exchangeMcpToken, hashMcpSecret, issueMcpAuthorizationCode,
  mcpPkceChallenge, registerMcpClient, revokeMcpOAuthToken, validateMcpAuthorization,
} from '@/lib/server/mcp-oauth'
import { getApiEdition, getApiRelease, listApiEditions, listApiReleases, mutateApiDraft } from '@/lib/server/release-api'
import { createOwnedRelease, updateReleaseStatus } from '@/lib/server/releases'
import { authenticateStudioToken, exchangeStudioToken, issueStudioAuthorizationCode, revokeStudioToken } from '@/lib/server/studio-oauth'

const issuer = 'http://127.0.0.1:3100'
const redirectUri = 'http://127.0.0.1:3100/client-callback'
const firstPage = { cursor: null, limit: 100 }

async function author() {
  const id = randomUUID()
  const email = `${id}@example.test`
  await dbQuery(`INSERT INTO users (id, email, handle, display_name, public_role, is_admin)
    VALUES ($1, $2, $3, 'Проверка API', 'author', TRUE)`, [id, email, `test-${id}`])
  return { id, email }
}

async function authorization(userId: string, scope: string = STUDIO_READ_WRITE): Promise<StudioTokenRequest> {
  const verifier = randomBytes(32).toString('base64url')
  const code = await issueStudioAuthorizationCode({
    client_id: STUDIO_CLIENT_ID, redirect_uri: redirectUri, response_type: 'code', state: 'test',
    code_challenge_method: 'S256', code_challenge: mcpPkceChallenge(verifier), scope,
  }, userId)
  if (!code) throw new Error('Не выдан тестовый OAuth-код')
  return { client_id: STUDIO_CLIENT_ID, redirect_uri: redirectUri, code, code_verifier: verifier, grant_type: 'authorization_code' as const }
}

async function bearer(userId: string, scope?: string) {
  const grant = await exchangeStudioToken(await authorization(userId, scope))
  if (!grant) throw new Error('Не выдан тестовый токен')
  return grant.access_token
}

test.describe('REST v1 на PostgreSQL', () => {
  test.beforeEach(() => {
    process.env.AUTH_SECRET = 'fixture-auth-secret-not-for-production'
    process.env.NEXT_PUBLIC_BASE_URL = issuer
    process.env.CANFLY_STUDIO_OAUTH_REDIRECT_URI = redirectUri
  })

  test('PKCE, одноразовый код, отзыв, истечение, текущая роль и изоляция от MCP', async () => {
    const user = await author()
    process.env.MCP_OAUTH_ALLOWED_EMAILS = user.email
    const mcpCallback = `${issuer}/mcp-client`
    let mcpClientId: string | undefined
    try {
      const request = await authorization(user.id)
      expect(await exchangeStudioToken({ ...request, redirect_uri: `${redirectUri}-invalid` })).toBeNull()
      expect(await exchangeStudioToken({ ...request, resource: `${issuer}/api/mcp` })).toBeNull()
      expect(await exchangeStudioToken({ ...request, code_verifier: 'x'.repeat(43) })).toBeNull()

      const exchanges = await Promise.all([exchangeStudioToken(request), exchangeStudioToken(request)])
      expect(exchanges.filter(Boolean)).toHaveLength(1)
      const token = exchanges.find(Boolean)?.access_token ?? ''
      expect(await authenticateStudioToken(token)).toMatchObject({ id: user.id, scope: STUDIO_READ_WRITE })
      expect(await authenticateMcpOAuthToken(token)).toBeNull()
      await revokeMcpOAuthToken(token)
      expect(await authenticateStudioToken(token)).not.toBeNull()
      await revokeStudioToken(token)
      expect(await authenticateStudioToken(token)).toBeNull()

      const mcpClient = await registerMcpClient({ redirect_uris: [mcpCallback] })
      if (!mcpClient) throw new Error('Не зарегистрирован тестовый MCP-клиент')
      mcpClientId = mcpClient.client_id
      const mcpInput = await validateMcpAuthorization({
        client_id: mcpClientId, redirect_uri: mcpCallback, response_type: 'code', state: 'test-mcp',
        code_challenge_method: 'S256', code_challenge: mcpPkceChallenge(request.code_verifier),
      })
      if (!mcpInput) throw new Error('Не подтверждён запрос MCP')
      const mcpCode = await issueMcpAuthorizationCode({ ...mcpInput, userId: user.id })
      if (!mcpCode) throw new Error('Не выдан тестовый код MCP')
      const mcpGrant = await exchangeMcpToken({
        grant_type: 'authorization_code', client_id: mcpClientId, code: mcpCode, code_verifier: request.code_verifier, redirect_uri: mcpCallback,
      })
      if (!mcpGrant) throw new Error('Не выдан тестовый токен MCP')
      expect(await authenticateStudioToken(mcpGrant.access_token)).toBeNull()
      expect(await authenticateMcpOAuthToken(mcpGrant.access_token)).toBe(user.id)
      await revokeMcpOAuthToken(mcpGrant.access_token, randomUUID())
      expect(await authenticateMcpOAuthToken(mcpGrant.access_token)).toBe(user.id)
      const refreshed = await exchangeMcpToken({
        grant_type: 'refresh_token', client_id: mcpClientId, refresh_token: mcpGrant.refresh_token,
      })
      if (!refreshed) throw new Error('Не обновлён тестовый токен MCP')
      await revokeMcpOAuthToken(refreshed.access_token, mcpClientId)
      expect(await authenticateMcpOAuthToken(refreshed.access_token)).toBeNull()

      const expiring = await bearer(user.id, STUDIO_READ)
      await dbQuery(`UPDATE mcp_oauth_grants SET access_expires_at = NOW() - INTERVAL '1 second' WHERE access_token_hash = $1`,
        [hashMcpSecret(expiring)])
      expect(await authenticateStudioToken(expiring)).toBeNull()

      const demoted = await bearer(user.id)
      await dbQuery(`UPDATE users SET public_role = 'reader' WHERE id = $1`, [user.id])
      expect(await authenticateStudioToken(demoted)).toBeNull()
    } finally {
      delete process.env.MCP_OAUTH_ALLOWED_EMAILS
      await dbQuery('DELETE FROM users WHERE id = $1', [user.id])
      if (mcpClientId) await dbQuery('DELETE FROM mcp_oauth_clients WHERE id = $1', [mcpClientId])
    }
  })

  test('владелец и релиз атомарны; автор редактирует только свои черновики всех форматов', async () => {
    const owner = await author()
    const other = await author()
    const slug = `fixture-${randomUUID()}`
    try {
      await expect(createOwnedRelease(randomUUID(), { title: 'Откат', slug })).rejects.toMatchObject({ code: '23503' })
      expect(await dbQueryOne('SELECT id FROM releases WHERE slug = $1', [slug])).toBeNull()
      const token = await bearer(owner.id)
      const foreign = await bearer(other.id)
      const readonly = await bearer(owner.id, STUDIO_READ)
      await expect(mutateApiDraft(readonly, { kind: 'createRelease', data: { title: 'Чтение', slug } }))
        .rejects.toMatchObject({ status: 403 })

      const release = await mutateApiDraft(token, { kind: 'createRelease', data: { title: 'Черновик', slug, description: 'Сохраняется' } })
      expect(await dbQueryOne('SELECT user_id, role FROM release_collaborators WHERE release_id = $1', [release.id]))
        .toEqual({ user_id: owner.id, role: 'owner' })
      expect(await getApiRelease(release.id, null)).toBeNull()
      await dbQuery(`INSERT INTO release_collaborators (release_id, user_id, role) VALUES ($1, $2, 'editor')`, [release.id, other.id])
      expect(await getApiRelease(release.id, other.id)).toBeNull()
      await expect(mutateApiDraft(foreign, { kind: 'patchRelease', releaseId: release.id, data: { title: 'Чужой' } }))
        .rejects.toMatchObject({ status: 404 })
      expect(await mutateApiDraft(token, { kind: 'patchRelease', releaseId: release.id, data: { genre: 'Жанр' } }))
        .toMatchObject({ id: release.id, description: 'Сохраняется', genre: 'Жанр' })

      const ids: string[] = []
      for (const format of editionFormatSchema.options) {
        const edition = await mutateApiDraft(token, { kind: 'createEdition', releaseId: release.id, data: { format } })
        ids.push(edition.id)
        expect(await mutateApiDraft(token, { kind: 'patchEdition', releaseId: release.id, editionId: edition.id, data: { platform: 'Canfly' } }))
          .toMatchObject({ id: edition.id, format, status: 'draft', platform: 'Canfly' })
        expect(await getApiEdition(edition.id, null, null)).toBeNull()
      }
      const page = await listApiEditions(release.id, owner.id, { cursor: null, limit: 3 })
      expect(page?.items).toHaveLength(3)
      const cursor = Buffer.from(page?.next_cursor ?? '', 'base64url').toString('utf8')
      const next = await listApiEditions(release.id, owner.id, { cursor, limit: 100 })
      expect([...page?.items ?? [], ...next?.items ?? []].map(item => item.id).sort()).toEqual(ids.sort())
      expect(await listApiEditions(release.id, other.id, firstPage)).toBeNull()

      await dbQuery(`UPDATE editions SET status = 'published' WHERE id = $1`, [ids[0]])
      await expect(mutateApiDraft(token, { kind: 'patchEdition', releaseId: release.id, editionId: ids[0], data: { platform: 'Нет' } }))
        .rejects.toMatchObject({ code: 'draft_required' })

      let blocked: ReturnType<typeof mutateApiDraft> | undefined
      await withTransaction(async client => {
        await client.query(`UPDATE releases SET status = 'published' WHERE id = $1`, [release.id])
        blocked = mutateApiDraft(token, { kind: 'patchRelease', releaseId: release.id, data: { title: 'Нет' } })
        void blocked.catch(() => undefined)
      })
      await expect(blocked).rejects.toMatchObject({ code: 'draft_required' })
      await expect(mutateApiDraft(token, { kind: 'createEdition', releaseId: release.id, data: { format: 'book' } }))
        .rejects.toMatchObject({ code: 'draft_required' })
      expect(await getApiRelease(release.id, null)).toMatchObject({ title: 'Черновик' })
    } finally {
      await dbQuery('DELETE FROM releases WHERE slug = $1', [slug])
      await dbQuery('DELETE FROM users WHERE id = ANY($1::uuid[])', [[owner.id, other.id]])
    }
  })

  test('публичное чтение не раскрывает закрытые поля и неготовые издания', async () => {
    const owner = await author()
    const release = await createOwnedRelease(owner.id, {
      title: 'Тестовый релиз', slug: `fixture-${randomUUID()}`, show_in_catalog: false,
      editor_notes: 'секрет', authors: [{ name: 'Автор', role: 'Текст', email: 'секрет' }],
    })
    try {
      await updateReleaseStatus(release.id, 'published')
      expect((await listApiReleases(null, firstPage)).items.map(item => item.id)).not.toContain(release.id)
      const published = await getApiRelease(release.id, null)
      expect(published?.authors).toEqual([{ name: 'Автор', role: 'Текст' }])
      expect(published).not.toHaveProperty('editor_notes')
      expect(published).not.toHaveProperty('show_in_catalog')

      const hidden = await createEdition({ release_id: release.id, format: 'digital', external_url: 'https://example.test/draft' })
      const empty = await createEdition({ release_id: release.id, status: 'published' })
      expect(await getApiEdition(hidden.id, null, null)).toBeNull()
      expect(await getApiEdition(empty.id, null, null)).toBeNull()
      expect(await listApiEditions(release.id, null, firstPage)).toEqual({ items: [], next_cursor: null })
      for (const format of editionFormatSchema.options) {
        const edition = await createEdition({
          release_id: release.id, format, status: 'published', external_url: 'https://example.test/external', artwork_url: 'https://example.test/picture',
        })
        if (format !== 'digital' && format !== 'artwork') await dbQuery(
          `INSERT INTO chapters (edition_id, title, chapter_index, content, status) VALUES ($1, 'Тест', 1, 'Контент', 'published')`,
          [edition.id],
        )
        const item = await getApiEdition(edition.id, null, null)
        expect(item).toMatchObject({ id: edition.id, format, status: 'published' })
        expect(item).not.toHaveProperty('external_url')
        expect(item).not.toHaveProperty('artwork_url')
      }
      expect((await listApiEditions(release.id, null, firstPage))?.items).toHaveLength(8)
      await updateReleaseStatus(release.id, 'archived')
      expect(await listApiEditions(release.id, null, firstPage)).toBeNull()
    } finally {
      await dbQuery('DELETE FROM releases WHERE id = $1', [release.id])
      await dbQuery('DELETE FROM users WHERE id = $1', [owner.id])
    }
  })

  test('короткий код требует адрес, удалённый аккаунт не проходит вход', async () => {
    const user = await author()
    const code = '12345678'
    const link = randomBytes(32).toString('hex')
    try {
      await dbQuery(`INSERT INTO magic_tokens (token, link_token, email, expires_at) VALUES ($1, $2, $3, NOW() + INTERVAL '1 minute')`,
        [storedMagicToken(code, user.email), storedMagicToken(link), user.email])
      expect(await validateAndConsumeMagicToken(code)).toBeNull()
      expect(await dbQueryOne('SELECT used FROM magic_tokens WHERE email = $1', [user.email])).toEqual({ used: false })
      expect(await validateAndConsumeMagicToken(code, { expectedEmail: user.email })).toEqual({ userId: user.id, email: user.email })
      await dbQuery(`UPDATE magic_tokens SET used = FALSE WHERE email = $1`, [user.email])
      await dbQuery('UPDATE users SET is_deleted = TRUE WHERE id = $1', [user.id])
      expect(await validateAndConsumeMagicToken(link, { byLink: true })).toBeNull()
      expect(await validateAndConsumeMagicToken(code, { expectedEmail: user.email })).toBeNull()
    } finally {
      await dbQuery('DELETE FROM magic_tokens WHERE email = $1', [user.email])
      await dbQuery('DELETE FROM users WHERE id = $1', [user.id])
    }
  })

  async function magicToken(email: string) {
    const code = String(10_000_000 + Math.floor(Math.random() * 90_000_000))
    const link = randomBytes(32).toString('hex')
    await dbQuery(`INSERT INTO magic_tokens (token, link_token, email, expires_at) VALUES ($1, $2, $3, NOW() + INTERVAL '5 minutes')`,
      [storedMagicToken(code, email), storedMagicToken(link), email])
    return { code, link }
  }

  /** Неверные коды для случайных адресов, не больше лимита на один адрес. */
  async function failedCodes(total: number, networkSubject?: string) {
    for (let sent = 0; sent < total;) {
      const email = `${randomUUID()}@example.test`
      for (let attempt = 0; attempt < MAX_MAGIC_ATTEMPTS && sent < total; attempt++, sent++) {
        expect(await validateAndConsumeMagicToken('00000000', { expectedEmail: email, networkSubject })).toBeNull()
      }
    }
  }

  test('поток неверных кодов не закрывает вход остальным пользователям', async () => {
    const user = await author()
    try {
      const first = await magicToken(user.email)
      // Прежний общий бакет закрывался после 300 попыток в минуту на весь сайт.
      await failedCodes(305)
      expect(await validateAndConsumeMagicToken(first.link, { byLink: true })).toEqual({ userId: user.id, email: user.email })
      const second = await magicToken(user.email)
      expect(await validateAndConsumeMagicToken(second.code, { expectedEmail: user.email }))
        .toEqual({ userId: user.id, email: user.email })
    } finally {
      await dbQuery('DELETE FROM magic_tokens WHERE email = $1', [user.email])
      await dbQuery('DELETE FROM users WHERE id = $1', [user.id])
    }
  })

  test('сетевой лимит кодов касается только своего адреса и не трогает ссылки', async () => {
    const user = await author()
    const attacker = `test-${randomUUID()}`
    try {
      await failedCodes(MAX_MAGIC_CODES_PER_NETWORK, attacker)
      const first = await magicToken(user.email)
      expect(await validateAndConsumeMagicToken(first.code, { expectedEmail: user.email, networkSubject: attacker })).toBeNull()
      // Отказ по лимиту не тратит токен и не засчитывается как неверный ввод.
      expect(await dbQueryOne('SELECT used, attempts FROM magic_tokens WHERE email = $1', [user.email]))
        .toEqual({ used: false, attempts: 0 })
      expect(await validateAndConsumeMagicToken(first.link, { byLink: true, networkSubject: attacker }))
        .toEqual({ userId: user.id, email: user.email })
      const second = await magicToken(user.email)
      expect(await validateAndConsumeMagicToken(second.code, { expectedEmail: user.email, networkSubject: `test-${randomUUID()}` }))
        .toEqual({ userId: user.id, email: user.email })
    } finally {
      await dbQuery('DELETE FROM magic_tokens WHERE email = $1', [user.email])
      await dbQuery('DELETE FROM users WHERE id = $1', [user.id])
    }
  })
})
