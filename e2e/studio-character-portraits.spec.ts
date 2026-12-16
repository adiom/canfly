import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { Client } from 'pg'

import { loadTestCredentials } from './setup/credentials'
import { requireE2eDatabaseUrl } from './setup/environment'
import { loginViaMagicToken } from './setup/login-helper'
import { pgConfig } from './setup/pg'

test.describe('Портреты персонажа в Studio v2', () => {
  test('промпт сохраняется, а аватар меняется только по отдельному действию', async ({ page, request }) => {
    const credentials = loadTestCredentials()
    if (!credentials) throw new Error('Не создан тестовый администратор')
    const characterId = randomUUID()
    const authorId = randomUUID()
    const authorEmail = `${authorId}@canfly.test`
    const imageUrl = 'https://test.public.blob.vercel-storage.com/portrait.png'
    const client = new Client(pgConfig(requireE2eDatabaseUrl()))
    await client.connect()
    try {
      await client.query(`INSERT INTO characters (id, slug, name, avatar)
        VALUES ($1, $1::uuid::text, 'Герой теста', '/original.png')`, [characterId])
      await client.query(`INSERT INTO users (id, email, handle, display_name, public_role)
        VALUES ($1, $2, $1::uuid::text, 'Автор теста', 'author')`, [authorId, authorEmail])
      await client.query(`INSERT INTO character_portraits (id, character_id, requested_by, prompt, status, image_url)
        VALUES ($1, $2, $3, 'Промпт варианта', 'ready', $4)`, [randomUUID(), characterId, credentials.userId, imageUrl])
      await page.route(imageUrl, (route) => route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZIbQAAAAASUVORK5CYII=', 'base64',
      ) }))
      await loginViaMagicToken(page, credentials.email)
      await page.goto(`/studio/characters-v2/${characterId}`)

      const prompt = page.getByLabel('Промпт для портрета')
      const avatar = page.getByLabel('Аватар (URL)')
      await prompt.fill('Закрытый промпт персонажа')
      await page.getByRole('button', { name: 'Сохранить промпт' }).click()
      await expect(page.getByRole('status')).toHaveText('Промпт сохранён')
      await page.reload()
      await expect(prompt).toHaveValue('Закрытый промпт персонажа')
      await expect(avatar).toHaveValue('/original.png')
      await page.getByRole('button', { name: 'Сделать аватаром' }).click()
      await expect(avatar).toHaveValue(imageUrl)
      await expect(page.getByText('Текущий аватар', { exact: true })).toBeVisible()

      const publicResponse = await request.get('/api/characters')
      expect(publicResponse.ok()).toBe(true)
      expect(await publicResponse.text()).not.toContain('Закрытый промпт персонажа')

      await page.context().clearCookies()
      await loginViaMagicToken(page, authorEmail)
      await page.goto(`/studio/characters-v2/${characterId}`)
      await expect(page.getByLabel('Аватар (URL)')).toBeDisabled()
      await expect(page.getByLabel('Промпт для портрета')).toHaveCount(0)
    } finally {
      await client.query('DELETE FROM characters WHERE id = $1', [characterId])
      await client.query('DELETE FROM users WHERE id = $1', [authorId])
      await client.end()
    }
  })
})
