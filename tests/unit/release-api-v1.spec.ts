import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { readBoundedText } from '@/lib/http-body'
import { STUDIO_CLIENT_ID } from '@/lib/oauth-clients'
import { editionCreateSchema, editionPatchSchema, releaseCreateSchema, releasePageSchema, releasePatchSchema } from '@/lib/schemas/release-api'
import { STUDIO_READ, STUDIO_READ_WRITE, studioAuthorizationSchema, studioRedirectSchema } from '@/lib/schemas/studio-oauth'
import { signOAuthConsent, verifyOAuthConsent } from '@/lib/server/oauth-consent'

test('принимает восемь форматов и отклоняет публикацию и чужие поля', () => {
  for (const format of ['book', 'comic', 'audiobook', 'album', 'magazine', 'audiorelease', 'digital', 'artwork']) {
    expect(editionCreateSchema.safeParse({ format }).success).toBe(true)
  }
  for (const input of [{ format: 'video' }, { format: 'book', release_id: randomUUID() }, { format: 'book', status: 'published' },
    { format: 'digital', external_url: 'javascript:alert(1)' }, { format: 'digital', external_url: 'https://name:secret@example.test' }]) {
    expect(editionCreateSchema.safeParse(input).success).toBe(false)
  }
  for (const input of [{}, { status: 'draft' }, { editor_notes: 'hidden' }, { license: 'Canfly' }, { description: '<img>' },
    { release_date: '2026-02-31' }, { authors: [{ name: 'Автор', role: 'Текст', email: 'secret' }] }]) {
    expect(releasePatchSchema.safeParse(input).success).toBe(false)
  }
  expect(releaseCreateSchema.safeParse({ title: 'Релиз', slug: 'fixture', release_date: '0000-01-01' }).success).toBe(false)
})

test('не даёт сменить формат существующего издания', () => {
  for (const format of editionCreateSchema.shape.format.options) {
    expect(editionPatchSchema.safeParse({ format }).success).toBe(false)
    expect(editionPatchSchema.safeParse({ format, platform: 'Canfly' }).success).toBe(false)
  }
  expect(editionPatchSchema.parse({ platform: 'Canfly', is_primary: true })).toEqual({ platform: 'Canfly', is_primary: true })
  expect(editionPatchSchema.safeParse({}).success).toBe(false)
  expect(releasePatchSchema.parse({ show_in_catalog: false, annotation: null })).toEqual({ show_in_catalog: false, annotation: null })
})

test('разбирает UUID-курсор и ограничивает размер страницы и тела', async () => {
  const uuid = randomUUID()
  expect(releasePageSchema.parse({ cursor: Buffer.from(uuid).toString('base64url'), limit: '100' })).toEqual({ cursor: uuid, limit: 100 })
  for (const input of [{ limit: '101' }, { limit: '1e1' }, { limit: '0' }, { cursor: 'bad' }, { offset: '20' }]) {
    expect(releasePageSchema.safeParse(input).success).toBe(false)
  }
  expect(await readBoundedText(new Response('тест'), 8)).toBe('тест')
  expect(await readBoundedText(new Response('тест'), 7)).toBeNull()
})

test('разрешает только явные Studio scopes и связывает согласие с ресурсом и аккаунтом', () => {
  const request = {
    client_id: STUDIO_CLIENT_ID, redirect_uri: 'https://example.test/callback', response_type: 'code',
    code_challenge_method: 'S256', code_challenge: 'A'.repeat(43), state: 'fixture', scope: STUDIO_READ,
  }
  expect(studioAuthorizationSchema.parse(request).scope).toBe(STUDIO_READ)
  expect(studioAuthorizationSchema.parse({ ...request, scope: 'canfly:studio:write canfly:studio:read' }).scope).toBe(STUDIO_READ_WRITE)
  expect(studioAuthorizationSchema.safeParse({ ...request, scope: 'canfly:content' }).success).toBe(false)
  expect(studioAuthorizationSchema.safeParse({ ...request, code_challenge_method: 'plain' }).success).toBe(false)
  expect(studioRedirectSchema.safeParse('https://example.test/callback?code=old').success).toBe(false)
  expect(studioRedirectSchema.safeParse('http://example.test/callback').success).toBe(false)

  const secret = process.env.AUTH_SECRET
  process.env.AUTH_SECRET = 'test-fixture-not-a-production-secret'
  try {
    const user = randomUUID()
    const signed = signOAuthConsent('studio', user, request)
    expect(verifyOAuthConsent('studio', user, signed)).toEqual(request)
    expect(verifyOAuthConsent('studio', randomUUID(), signed)).toBeNull()
    expect(verifyOAuthConsent('mcp', user, signed)).toBeNull()
  } finally {
    if (secret === undefined) delete process.env.AUTH_SECRET
    else process.env.AUTH_SECRET = secret
  }
})
