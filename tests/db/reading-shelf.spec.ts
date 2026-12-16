import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { dbQuery } from '@/lib/db'
import { setReadingCompleted } from '@/lib/server/reading-progress'
import { fetchShelf } from '@/lib/server/user-profile'

test('полка выбирает последние издания до лимита и хранит отметку отдельно для каждого читателя', async () => {
  const user = randomUUID()
  const other = randomUUID()
  const release = randomUUID()
  const editions = Array.from({ length: 7 }, () => randomUUID()).sort()
  try {
    await dbQuery(
      "INSERT INTO users (id, handle, display_name) VALUES ($1, $3, 'Читатель'), ($2, $4, 'Другой читатель')",
      [user, other, user, other],
    )
    await dbQuery("INSERT INTO releases (id, slug, title, status) VALUES ($1, $2, 'Полка', 'published')", [release, release])
    for (const [index, id] of editions.entries()) {
      await dbQuery("INSERT INTO editions (id, release_id, slug, format, status) VALUES ($1, $2, $3, 'book', 'published')", [id, release, id])
      const [chapter] = await dbQuery<{ id: string }>(
        "INSERT INTO chapters (edition_id, title, chapter_index, status) VALUES ($1, 'Финал', 1, 'published') RETURNING id", [id],
      )
      await dbQuery(
        `INSERT INTO reading_progress (edition_id, chapter_id, user_id, progress_percent, last_read_at)
         VALUES ($1, $2, $3, 100, CURRENT_DATE + $4::int * INTERVAL '1 hour')`,
        [id, chapter.id, user, index],
      )
    }
    const newest = editions[6]
    const preview = await fetchShelf(user)
    expect(preview.map(item => item.edition_id)).toEqual([...editions].reverse().slice(0, 6))
    expect(preview[0]).toMatchObject({ completed: false, progress_percent: 100 })
    expect(await fetchShelf(other, 'library')).toEqual([])
    await Promise.all([setReadingCompleted(newest, user, true), setReadingCompleted(newest, user, true)])
    const library = await fetchShelf(user, 'library')
    expect(library).toHaveLength(7)
    expect(library.filter(item => item.completed).map(item => item.edition_id)).toEqual([newest])
    expect((await fetchShelf(user))[0].edition_id).toBe(editions[5])
    expect(await fetchShelf(other, 'library')).toEqual([])
    await setReadingCompleted(newest, user, false)
    expect((await fetchShelf(user))[0]).toEqual(preview[0])

    // A reader can finish a one-page edition before the debounced progress save.
    await setReadingCompleted(newest, other, true)
    expect(await fetchShelf(other, 'library')).toMatchObject([{ edition_id: newest, completed: true }])
    await dbQuery("UPDATE editions SET status = 'draft' WHERE id = $1", [newest])
    expect(await setReadingCompleted(newest, other, true)).toBeNull()
    expect(await fetchShelf(other, 'library')).toEqual([])
  } finally {
    await dbQuery('DELETE FROM releases WHERE id = $1', [release])
    await dbQuery('DELETE FROM users WHERE id IN ($1, $2)', [user, other])
  }
})
