import { randomBytes, randomInt, randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { Client } from 'pg'
import { STUDIO_CLIENT_ID } from '../lib/oauth-clients'
import { STUDIO_READ, STUDIO_READ_WRITE } from '../lib/schemas/studio-oauth'
import { mcpPkceChallenge } from '../lib/server/mcp-oauth'
import { requireE2eDatabaseUrl } from './setup/environment'
import { pgConfig } from './setup/pg'

test.describe('внешний клиент Studio', () => {
  test('согласие после входа, PKCE, изоляция от MCP, создание и отзыв', async ({ page, playwright, request, baseURL }) => {
    test.setTimeout(120_000)
    const redirectUri = 'http://127.0.0.1:3102/studio-test-callback'
    test.skip(process.env.CANFLY_STUDIO_OAUTH_REDIRECT_URI !== redirectUri, 'Нужен локальный callback для Studio OAuth')
    const email = 'canfly-ci-oauth@example.test'
    expect(process.env.MCP_OAUTH_ALLOWED_EMAILS?.split(',').map(value => value.trim())).toContain(email)
    const staticMcpToken = process.env.MCP_TOKEN
    expect(staticMcpToken, 'Для проверки нужен тестовый статический ключ MCP').toBeTruthy()
    const db = new Client(pgConfig(requireE2eDatabaseUrl()))
    const author = randomUUID()
    const slug = `fixture-${randomUUID()}`
    const challenge = mcpPkceChallenge(randomBytes(32).toString('base64url'))
    const link = randomBytes(32).toString('hex')
    const verifier = randomBytes(32).toString('base64url')
    const query = new URLSearchParams({
      response_type: 'code', client_id: STUDIO_CLIENT_ID, redirect_uri: redirectUri,
      scope: STUDIO_READ_WRITE, state: 'fixture-state',
      code_challenge_method: 'S256', code_challenge: mcpPkceChallenge(verifier),
    })

    let mcpClientId: string | undefined
    await db.connect()
    try {
      await db.query(`INSERT INTO users (id, email, handle, display_name, public_role)
        VALUES ($1, $2, $3, 'Тестовый автор', 'author')`, [author, email, `test-${author}`])
      await db.query(`INSERT INTO magic_tokens (token, link_token, email, expires_at) VALUES ($1, $2, $3, NOW() + INTERVAL '5 minutes')`,
        [String(randomInt(10_000_000, 100_000_000)), link, email])

      await page.goto(`/oauth/studio/authorize?${query}`)
      await expect(page.getByRole('link', { name: 'Войти в Canfly' })).toBeVisible()
      const login = await playwright.request.newContext({ baseURL })
      try {
        const { csrfToken } = await (await login.get('/api/auth/csrf')).json() as { csrfToken: string }
        const signIn = await login.post('/api/auth/callback/credentials', {
          headers: { 'X-Auth-Return-Redirect': '1' },
          form: { csrfToken, token: link, via: 'link', callbackUrl: `${baseURL}/profile` },
        })
        expect(signIn.ok()).toBe(true)
        const session = await login.get('/api/auth/session')
        expect(await session.json()).toMatchObject({ user: { id: author } })
        await page.context().addCookies((await login.storageState()).cookies)
      } finally {
        await login.dispose()
      }
      await page.context().route(`${redirectUri}**`, route => route.fulfill({ contentType: 'text/html', body: 'Тестовый callback' }))

      const invalid = new URLSearchParams(query)
      invalid.set('redirect_uri', `${redirectUri}-invalid`)
      await page.goto(`/oauth/studio/authorize?${invalid}`)
      await expect(page.getByText('Недействительный запрос.', { exact: false })).toBeVisible()

      await page.goto(`/oauth/studio/authorize?${query}`)
      await expect(page.getByText('Аккаунт: Тестовый автор', { exact: false })).toBeVisible()
      await page.getByRole('button', { name: 'Разрешить доступ' }).click()
      await page.waitForURL(url => url.pathname === '/studio-test-callback' && url.searchParams.has('code'), { timeout: 20_000 })
      const result = new URL(page.url()).searchParams
      expect(result.get('state')).toBe('fixture-state')
      expect(result.get('iss')).toBe(baseURL)
      const tokenInput = {
        grant_type: 'authorization_code', client_id: STUDIO_CLIENT_ID, redirect_uri: redirectUri,
        code: result.get('code') ?? '', code_verifier: verifier,
      }

      expect((await request.post('/api/oauth/studio/token', { form: { ...tokenInput, code_verifier: challenge } })).status()).toBe(400)
      const grant = await request.post('/api/oauth/studio/token', { form: tokenInput })
      expect(grant.status()).toBe(200)
      const { access_token: token } = await grant.json() as { access_token: string }
      expect((await request.post('/api/oauth/studio/token', { form: tokenInput })).status()).toBe(400)
      const headers = { Authorization: `Bearer ${token}` }

      expect((await page.request.get('/api/v1/me')).status()).toBe(401)
      const me = await request.get('/api/v1/me', { headers })
      expect(me.headers()['cache-control']).toBe('no-store')
      expect(await me.json()).toMatchObject({ id: author, scopes: [STUDIO_READ, 'canfly:studio:write'] })
      expect(await me.json()).not.toHaveProperty('email')
      expect((await request.get('/api/v1/releases?limit=101')).status()).toBe(400)
      expect((await request.post('/api/v1/me/releases', { headers, data: { title: 'API', slug, status: 'published' } })).status()).toBe(400)

      const draft = await request.post('/api/v1/me/releases', { headers, data: { title: 'API', slug } })
      expect(draft.status()).toBe(201)
      const path = draft.headers().location
      const { id } = await draft.json() as { id: string }
      expect((await request.get(`/api/v1/releases/${id}`)).status()).toBe(404)
      expect((await request.get(path, { headers })).status()).toBe(200)
      expect((await request.patch(path, { headers, data: { title: 'API черновик' } })).status()).toBe(200)
      const edition = await request.post(`${path}/editions`, { headers, data: { format: 'artwork' } })
      expect(edition.status()).toBe(201)
      const editionDetail = await request.get(edition.headers().location, { headers })
      expect(editionDetail.headers()['content-type']).toContain('application/json')
      expect(editionDetail.status()).toBe(200)
      expect((await request.patch(edition.headers().location, { headers, data: { platform: 'Canfly' } })).status()).toBe(200)
      // Формат задаётся только при создании: смена превратила бы главы в страницы или треки.
      const formatChange = await request.patch(edition.headers().location, { headers, data: { format: 'comic' } })
      expect(formatChange.status()).toBe(400)
      expect(await formatChange.json()).toEqual({ error: { code: 'invalid_body' } })
      expect(await (await request.get(edition.headers().location, { headers })).json()).toMatchObject({ format: 'artwork', platform: 'Canfly' })

      await page.goto('/studio/new')
      await page.getByRole('button', { name: /^Релиз/ }).click()
      await page.waitForURL(/\/studio\/releases\/[a-f0-9-]+$/)
      const studioId = new URL(page.url()).pathname.split('/').at(-1)
      expect((await request.get(`/api/v1/me/releases/${studioId}`, { headers })).status()).toBe(200)

      // Оба OAuth-токена принадлежат одному администратору из allowlist.
      await db.query('UPDATE users SET is_admin = TRUE WHERE id = $1', [author])
      const mcpCallback = 'http://127.0.0.1:3102/mcp-test-callback'
      const registration = await request.post('/api/oauth/mcp/register', {
        data: { client_name: 'Проверка изоляции', redirect_uris: [mcpCallback] },
      })
      expect(registration.status()).toBe(201)
      const { client_id: clientId } = await registration.json() as { client_id: string }
      mcpClientId = clientId
      const mcpVerifier = randomBytes(32).toString('base64url')
      const mcpQuery = new URLSearchParams({
        response_type: 'code', client_id: clientId, redirect_uri: mcpCallback,
        state: 'fixture-mcp-state', code_challenge_method: 'S256', code_challenge: mcpPkceChallenge(mcpVerifier),
      })
      await page.context().route(`${mcpCallback}**`, route => route.fulfill({ contentType: 'text/html', body: 'Тестовый callback MCP' }))
      await page.goto(`/oauth/mcp/authorize?${mcpQuery}`)
      await expect(page.getByRole('heading', { name: 'Подключить Проверка изоляции?' })).toBeVisible()
      await page.getByRole('button', { name: 'Разрешить доступ' }).click()
      await page.waitForURL(url => url.pathname === '/mcp-test-callback' && url.searchParams.has('code'))
      const mcpResult = new URL(page.url()).searchParams
      expect(mcpResult.get('state')).toBe('fixture-mcp-state')
      const mcpGrant = await request.post('/api/oauth/mcp/token', {
        form: {
          grant_type: 'authorization_code', client_id: clientId, redirect_uri: mcpCallback,
          code: mcpResult.get('code') ?? '', code_verifier: mcpVerifier,
        },
      })
      expect(mcpGrant.status()).toBe(200)
      const { access_token: mcpToken } = await mcpGrant.json() as { access_token: string }
      const tools = (authorization: string) => request.post('/api/mcp', {
        headers: { Authorization: authorization, Accept: 'application/json, text/event-stream' },
        data: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      })
      for (const credential of [mcpToken, staticMcpToken]) {
        const auth = { Authorization: `Bearer ${credential}` }
        const list = await tools(auth.Authorization)
        expect(list.status()).toBe(200)
        expect(await list.text()).toContain('canfly_list_releases')
        expect((await request.get('/api/v1/me', { headers: auth })).status()).toBe(401)
      }
      expect((await tools(headers.Authorization)).status()).toBe(401)
      expect((await request.get('/api/v1/me', { headers })).status()).toBe(200)

      const revoke = await request.post('/api/oauth/studio/revoke', { form: { client_id: STUDIO_CLIENT_ID, token } })
      expect(revoke.status()).toBe(200)
      expect((await request.get('/api/v1/me', { headers })).status()).toBe(401)
    } finally {
      await db.query(`DELETE FROM releases WHERE slug = $1 OR id IN
        (SELECT release_id FROM release_collaborators WHERE user_id = $2 AND role = 'owner')`, [slug, author])
      await db.query('DELETE FROM magic_tokens WHERE email = $1 AND link_token = $2', [email, link])
      await db.query('DELETE FROM users WHERE id = $1', [author])
      if (mcpClientId) await db.query('DELETE FROM mcp_oauth_clients WHERE id = $1', [mcpClientId])
      await db.end()
    }
  })
})
