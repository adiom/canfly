import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { encode } from 'next-auth/jwt'
import { dbQuery } from '@/lib/db'

const ownerId = process.env.CANFLY_TACT_OWNER_ID

async function setTestSession(page: Page, baseURL: string, id: string) {
  const secret = process.env.AUTH_SECRET
  if (!secret) throw new Error('Для тестового сервера задайте одноразовый AUTH_SECRET')
  // Playwright запускает свой HTTP-сервер на 127.0.0.1. Сессия нужна
  // для проверки прав Planner независимо от доставки magic-link и proxy профиля.
  const name = 'authjs.session-token'
  const value = await encode({ token: { id, sub: id, isAdmin: true }, secret, salt: name, maxAge: 600 })
  await page.context().addCookies([{ name, value, url: baseURL, httpOnly: true, sameSite: 'Lax' }])
  const session = await page.request.get('/api/auth/session')
  expect(await session.json()).toMatchObject({ user: { id } })
}

test.describe('Закрытый Canfly Tact', () => {
  test.skip(!ownerId, 'Укажите CANFLY_TACT_OWNER_ID для одноразового рабочего пространства')

  test('доступ, сценарий владельца и мобильная карточка', async ({ page, browser, request, baseURL }) => {
    test.setTimeout(120_000)
    page.setDefaultTimeout(10_000)
    const owner = ownerId!
    const outsider = randomUUID()
    const space = randomUUID()
    const guest = await browser.newContext()
    const telemetry = new Set<string>()
    page.on('request', (req) => {
      const url = new URL(req.url())
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return
      if (url.hostname !== '127.0.0.1' || /^\/_vercel\/(insights|speed-insights)(\/|$)/.test(url.pathname)) {
        telemetry.add(`${url.hostname}${url.pathname}`)
      }
    })

    try {
      await dbQuery(`INSERT INTO users (id, handle, display_name, is_admin)
        VALUES ($1, $1::uuid::text, 'Владелец', true), ($2, $2::uuid::text, 'Другой администратор', true)`,
      [owner, outsider])
      await dbQuery("INSERT INTO tact_workspaces (id, owner_user_id, title, enabled) VALUES ($1, $2, 'Планировщик', true)", [space, owner])

      const denied = await guest.newPage()
      expect((await denied.goto('/tact'))?.status()).toBe(404)
      await setTestSession(denied, baseURL!, outsider)
      expect((await denied.goto('/tact/projects'))?.status()).toBe(404)

      await setTestSession(page, baseURL!, owner)
      await page.goto('/')
      const response = await page.goto('/tact')
      expect(response?.headers()['x-robots-tag']).toBe('noindex, nofollow')
      // next dev выставляет no-cache, must-revalidate поверх заголовков страницы.
      expect(response?.headers()['cache-control']).toMatch(/no-store|no-cache, must-revalidate/)
      await expect(page.getByRole('heading', { name: 'Сегодня' })).toBeVisible()
      await expect(page.getByText('На этот период ничего не назначено.')).toBeVisible()

      await page.getByRole('link', { name: 'Проекты' }).click()
      await page.getByLabel('Название проекта').fill('Личный проект')
      await page.getByLabel('Цель проекта').fill('Проверить приёмку')
      let unauthenticatedActionChecked = false
      await page.route('**/tact/projects', async (route) => {
        const intercepted = route.request()
        const action = intercepted.headers()['next-action']
        const contentType = intercepted.headers()['content-type']
        const data = intercepted.postDataBuffer()
        if (intercepted.method() === 'POST' && action && contentType && data) {
          const deniedResponse = await request.post(intercepted.url(), {
            headers: { 'next-action': action, 'content-type': contentType },
            data,
          })
          expect(await deniedResponse.text()).toContain('Нет доступа к Canfly Tact.')
          unauthenticatedActionChecked = true
        }
        await route.continue()
      })
      await page.getByRole('button', { name: 'Создать проект' }).click()
      await expect(page.getByRole('heading', { name: 'Личный проект' })).toBeVisible()
      expect(unauthenticatedActionChecked).toBe(true)
      await expect(page).toHaveTitle('Canfly Tact')
      await page.getByLabel('Название плана').fill('Тестовый план')
      await page.getByRole('button', { name: 'Создать план' }).click()
      await expect(page.getByRole('heading', { name: 'Тестовый план' })).toBeVisible()
      await page.getByLabel('Название задачи').fill('Проверить результат')
      await page.getByRole('combobox', { name: 'План', exact: true }).selectOption({ label: 'Тестовый план' })
      await page.getByLabel('Следующий шаг').fill('Сверить по критерию')
      await page.getByRole('button', { name: 'Создать задачу' }).click()
      await expect(page.getByRole('heading', { name: 'Проверить результат' })).toBeVisible()

      await page.getByLabel('Дата работы').fill('2026-12-24')
      await page.getByRole('button', { name: 'Назначить день' }).click()
      await expect(page.getByText('День · 2026-12-24')).toBeVisible()
      await page.getByLabel('Понедельник нужной недели').fill('2026-12-21')
      await page.getByRole('button', { name: 'Назначить неделю' }).click()
      await expect(page.getByText('Неделя с 2026-12-21').first()).toBeVisible()
      await page.getByRole('button', { name: 'Подготовить к работе' }).click()
      await expect(page.getByRole('button', { name: 'Начать работу' })).toBeVisible()
      await page.getByLabel('Причина блокировки (пусто, чтобы снять)').fill('Нужны материалы')
      await page.getByRole('button', { name: 'Сохранить блокировку' }).click()
      await expect(page.getByText('«Начать работу» доступно после снятия блокировки.')).toBeVisible()
      await page.getByLabel('Причина блокировки (пусто, чтобы снять)').clear()
      await page.getByRole('button', { name: 'Сохранить блокировку' }).click()
      await page.getByRole('button', { name: 'Начать работу' }).click()
      await page.getByLabel('Результат', { exact: true }).fill('Готовый результат')
      await page.getByRole('button', { name: 'Представить результат' }).click()

      await page.setViewportSize({ width: 375, height: 812 })
      await page.getByLabel('Основание приёмки').fill('Проверено владельцем')
      await page.getByLabel('Подтверждаю приёмку результата').check()
      await page.getByRole('button', { name: 'Принять результат' }).click()
      await expect(page.getByText('Проверено владельцем')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
      await page.getByLabel('Причина повторного открытия').fill('Уточнить результат')
      await page.getByRole('button', { name: 'Открыть повторно' }).click()
      await expect(page.getByText('Уточнить результат')).toBeVisible()
      expect([...telemetry]).toEqual([])

      await dbQuery('UPDATE tact_workspaces SET enabled = false WHERE id = $1', [space])
      expect((await page.reload())?.status()).toBe(404)
    } finally {
      await guest.close()
      await dbQuery('DELETE FROM tact_events WHERE workspace_id = $1', [space])
      await dbQuery('DELETE FROM tact_commands WHERE workspace_id = $1', [space])
      await dbQuery('DELETE FROM tact_tasks WHERE workspace_id = $1', [space])
      await dbQuery('DELETE FROM tact_plans WHERE workspace_id = $1', [space])
      await dbQuery('DELETE FROM tact_projects WHERE workspace_id = $1', [space])
      await dbQuery('DELETE FROM tact_workspaces WHERE id = $1', [space])
      await dbQuery('DELETE FROM users WHERE id IN ($1, $2)', [owner, outsider])
    }
  })
})
