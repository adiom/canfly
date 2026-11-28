import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { createChapter } from '@/lib/server/chapters'
import { createEdition } from '@/lib/server/editions'
import { createRelease, deleteRelease } from '@/lib/server/releases'

test.describe('читалка комиксов VVVVV', () => {
  const slug = `e2e-comic-reader-${randomUUID()}`
  let releaseId: string | undefined

  test.beforeAll(async () => {
    const release = await createRelease({ title: 'Тестовый комикс', slug, status: 'published' })
    releaseId = release.id
    const edition = await createEdition({ release_id: release.id, slug, format: 'comic', status: 'published' })
    await createChapter({
      edition_id: edition.id,
      status: 'published',
      content: JSON.stringify(Array.from({ length: 8 }, () => '/apple-touch-icon.png')),
    })
  })

  test.afterAll(async () => {
    if (releaseId) await deleteRelease(releaseId)
  })

  test('показывает страницы и переключает их миниатюрами и стрелками', async ({ page }) => {
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 900 })
      const response = await page.goto(`/vvvvv/${slug}`)
      expect(response?.status()).toBe(200)

      const firstPage = page.getByRole('main').getByRole('img', { name: 'Страница 1', exact: true })
      const thumbnail = (number: number) => page.getByRole('button', { name: `Страница ${number}`, exact: true })
      await expect(firstPage).toBeInViewport()
      await expect.poll(() => firstPage.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
      await expect(thumbnail(1)).toHaveAttribute('aria-current', 'page')

      const nav = await page.getByRole('navigation', { name: 'Навигация' }).boundingBox()
      const header = await page.getByRole('banner').boundingBox()
      expect(nav!.y + nav!.height).toBeLessThanOrEqual(header!.y)

      await thumbnail(8).click()
      await expect(thumbnail(8)).toHaveAttribute('aria-current', 'page')
      await expect(page.getByRole('main').getByRole('img', { name: 'Страница 8', exact: true })).toBeInViewport()
      await page.keyboard.press('ArrowLeft')
      await expect(thumbnail(7)).toHaveAttribute('aria-current', 'page')
      await thumbnail(1).click()
      await expect(thumbnail(1)).toHaveAttribute('aria-current', 'page')
      await expect(firstPage).toBeInViewport()
    }
  })
})
