import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { dbQuery } from '@/lib/db'
import { loginViaMagicToken } from './setup/login-helper'

async function finishChapter(page: Page) {
  const footer = page.locator('.reader-footer')
  await expect(footer).toContainText('Глава 2 из 2')
  const match = (await footer.innerText()).match(/из (\d+) в главе/)
  if (!match) throw new Error('В ридере отсутствует число страниц главы')
  const count = Number(match[1])
  const end = new RegExp(`(?:Стр\\. |–)${count} из ${count} в главе`)
  for (let i = 0; i < count; i++) {
    const before = await footer.innerText()
    if (end.test(before)) return
    await page.keyboard.press('ArrowRight')
    await expect(footer).not.toHaveText(before)
  }
  await expect(footer).toContainText(end)
}

test.describe('Моя полка', () => {
  for (const width of [1440, 390]) {
    test(`возобновление и отметка на экране шириной ${width}px`, async ({ page }) => {
      const user = randomUUID()
      const slug = `shelf-${randomUUID()}`
      const email = `${slug}@canfly.test`
      const release = randomUUID()
      const edition = randomUUID()
      const paragraphs = Array.from({ length: 90 }, (_, i) => `<p>Абзац ${i}. Строка книги для чтения.</p>`).join('')
      try {
        await dbQuery("INSERT INTO users (id, login, handle, email, display_name) VALUES ($1, $2, $2, $3, 'Читатель')", [user, slug, email])
        await dbQuery("INSERT INTO releases (id, slug, title, status) VALUES ($1, $2, 'Письма', 'published')", [release, slug])
        await dbQuery("INSERT INTO editions (id, release_id, slug, format, status) VALUES ($1, $2, $3, 'book', 'published')", [edition, release, slug])
        await dbQuery(
          `INSERT INTO chapters (edition_id, chapter_index, title, content, status) VALUES
            ($1, 0, 'Начало', '<p>Начало книги</p>', 'published'), ($1, 1, 'Эпилог', $2, 'published')`, [edition, paragraphs],
        )
        await page.setViewportSize({ width, height: 850 })
        await page.goto('/profile/reading')
        await expect(page).toHaveURL(/\/login\?redirect=%2Fprofile%2Freading/)
        await loginViaMagicToken(page, email, '/profile/reading')
        await expect(page.getByRole('link', { name: 'Выбрать книгу' })).toBeVisible()

        await dbQuery(
          `INSERT INTO reading_progress (edition_id, chapter_id, user_id, progress_percent, position)
           SELECT edition_id, id, $2, 75, '{"paragraphIndex":65,"offset":0}'::jsonb FROM chapters
           WHERE edition_id = $1 AND chapter_index = 1`, [edition, user],
        )
        await page.goto('/')
        if (width === 390) await page.getByRole('button', { name: 'Открыть меню' }).click()
        else await page.getByRole('button', { name: 'Меню профиля' }).click()
        await page.getByRole(width === 390 ? 'link' : 'menuitem', { name: 'Моя полка' }).click()
        await page.getByRole('link', { name: 'Продолжить', exact: true }).click()
        await expect(page.getByRole('heading', { name: 'Эпилог' })).toBeVisible()
        await expect(page.locator('.reader-footer')).toContainText(/Глава 2 из 2 · Стр\. (?:[2-9]|[1-9]\d+)(?:–\d+)? из \d+ в главе/)
        await expect(page.getByText('Абзац 65. Строка книги для чтения.', { exact: true })).toBeInViewport()
        await page.getByRole('button', { name: 'Оглавление' }).click()
        await expect(page.getByText(/Позиция в издании · \d+%/)).toBeVisible()
        await page.getByRole('button', { name: 'Закрыть оглавление' }).click()
        await finishChapter(page)
        await page.getByRole('button', { name: 'Отметить как прочитанное' }).click()
        await page.getByRole('link', { name: 'На мою полку' }).click()
        await expect(page.getByRole('heading', { name: 'Дочитано 1' })).toBeVisible()
        const finished = page.getByRole('region', { name: 'Дочитано', exact: true })
        await finished.getByRole('link', { name: /Письма/ }).click()
        await finishChapter(page)
        await expect(page.getByRole('link', { name: 'На мою полку' })).toBeVisible()
        await page.getByRole('link', { name: 'На мою полку' }).click()
        await finished.getByRole('button', { name: 'Вернуть в «Читаю»' }).click()
        await expect(page.getByRole('heading', { name: 'Читаю 1' })).toBeVisible()
        await page.getByRole('button', { name: 'Отметить как прочитанное' }).click()
        await expect(page.getByRole('heading', { name: 'Дочитано 1' })).toBeVisible()
      } finally {
        if (!page.isClosed()) await page.close()
        await dbQuery('DELETE FROM releases WHERE id = $1', [release])
        await dbQuery('DELETE FROM users WHERE id = $1', [user])
      }
    })
  }
})
