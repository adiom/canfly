import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'

import { generatePortraitSchema } from '@/lib/schemas/character-portrait'
import { generateBanitaPortrait } from '@/lib/server/banita'

test('генерация требует подтверждения и промпт длиной до 2000 символов', () => {
  const input = { requestId: randomUUID(), prompt: '  Серебристая фигура  ', publishToBanita: true }
  expect(generatePortraitSchema.parse(input).prompt).toBe('Серебристая фигура')
  expect(generatePortraitSchema.safeParse({ ...input, publishToBanita: false }).success).toBe(false)
  expect(generatePortraitSchema.safeParse({ ...input, prompt: ' ' }).success).toBe(false)
  expect(generatePortraitSchema.safeParse({ ...input, prompt: 'а'.repeat(2001) }).success).toBe(false)
})

test('Banita получает только промпт и параметры ответа; внешние URL и таймауты не повторяются', async () => {
  const imageUrl = 'https://test.public.blob.vercel-storage.com/portrait.png'
  const response = await generateBanitaPortrait('Портрет', 'test-key', async (url, options) => {
    expect(url).toBe('https://banita.canfly.org/v1/images/generations')
    expect(options?.body).toBe(JSON.stringify({ prompt: 'Портрет', n: 1, response_format: 'url' }))
    expect(new Headers(options?.headers).get('authorization')).toBe('Bearer test-key')
    return Response.json({ data: [{ url: imageUrl }] })
  })
  expect(response).toEqual({ status: 'ready', imageUrl })

  const invalid = await generateBanitaPortrait('Портрет', 'test-key', async () =>
    Response.json({ data: [{ url: 'https://example.org/portrait.png' }] }),
  )
  expect(invalid.status).toBe('unknown')

  let calls = 0
  const timeout = await generateBanitaPortrait('Портрет', 'test-key', async () => {
    calls++
    throw new DOMException('Таймаут', 'TimeoutError')
  })
  expect(timeout.status).toBe('unknown')
  expect(calls).toBe(1)
})
