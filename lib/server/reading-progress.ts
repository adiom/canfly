import { dbQuery, dbQueryOne } from '@/lib/db'
import type { ReadingPosition } from '@/lib/reader/reading-position'

export async function isReadingCompleted(editionId: string, userId: string) {
  const row = await dbQueryOne<{ completed: boolean }>(
    'SELECT completed FROM edition_reading_status WHERE user_id = $1 AND edition_id = $2',
    [userId, editionId],
  )
  return row?.completed ?? false
}

export async function setReadingCompleted(editionId: string, userId: string, completed: boolean) {
  return dbQueryOne<{ completed: boolean }>(
    `INSERT INTO edition_reading_status (user_id, edition_id, completed)
     SELECT $1, e.id, $3 FROM editions e
     JOIN releases r ON r.id = e.release_id
     WHERE e.id = $2 AND e.format IN ('book', 'magazine')
       AND e.status = 'published' AND r.status = 'published'
       AND EXISTS (SELECT 1 FROM chapters ch WHERE ch.edition_id = e.id AND ch.status = 'published')
     ON CONFLICT (user_id, edition_id) DO UPDATE SET completed = EXCLUDED.completed
     RETURNING completed`,
    [userId, editionId, completed],
  )
}

let hasPositionColumn = false

async function supportsPosition() {
  if (hasPositionColumn) return true
  const row = await dbQueryOne<{ supported: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'reading_progress' AND column_name = 'position') AS supported`,
  )
  hasPositionColumn = row?.supported ?? false
  return hasPositionColumn
}

/**
 * Прогресс чтения пользователя по главе внутри издания.
 * ON CONFLICT использует тот же WHERE, что и частичный уникальный индекс.
 */
export async function upsertReadingProgress(params: {
  editionId: string
  chapterId: string
  userId: string
  progressPercent: number
  position?: ReadingPosition | null
}) {
  const clamped = Math.max(0, Math.min(100, params.progressPercent))
  const withPosition = await supportsPosition()
  // The partial unique index needs the same predicate in ON CONFLICT.
  return dbQueryOne<{ id: string }>(
    `INSERT INTO reading_progress (edition_id, chapter_id, user_id, progress_percent, last_read_at${withPosition ? ', position' : ''})
     VALUES ($1, $2, $3, $4, NOW()${withPosition ? ', $5::jsonb' : ''})
     ON CONFLICT (edition_id, chapter_id, user_id) WHERE user_id IS NOT NULL
     DO UPDATE SET progress_percent = EXCLUDED.progress_percent, last_read_at = NOW()${withPosition ? ', position = EXCLUDED.position' : ''}
     RETURNING id`,
    [params.editionId, params.chapterId, params.userId, clamped, ...(withPosition ? [params.position ?? null] : [])],
  )
}

/** Последняя прочитанная позиция пользователя в издании (для resume-функционала). */
export async function fetchReadingProgress(editionId: string, userId: string, includeUnpublished = false) {
  return dbQueryOne<{ chapter_id: string; progress_percent: string; position: ReadingPosition | null; last_read_at: Date }>(
    `SELECT chapter_id, progress_percent, to_jsonb(rp)->'position' AS position, last_read_at
     FROM reading_progress rp
     JOIN chapters ch ON ch.id = rp.chapter_id AND ch.edition_id = rp.edition_id
     WHERE rp.edition_id = $1 AND rp.user_id = $2 AND ($3 OR ch.status = 'published')
     ORDER BY rp.last_read_at DESC, rp.id DESC
     LIMIT 1`,
    [editionId, userId, includeUnpublished],
  )
}

/**
 * Прогресс по всем главам издания — для отметок в оглавлении.
 * progress_percent приходит из NUMERIC строкой, поэтому приводим к числу здесь.
 */
export async function fetchEditionProgressMap(
  editionId: string,
  userId: string,
): Promise<Record<string, number>> {
  const rows = await dbQuery<{ chapter_id: string; progress_percent: string }>(
    `SELECT chapter_id, progress_percent
     FROM reading_progress
     WHERE edition_id = $1 AND user_id = $2`,
    [editionId, userId],
  )

  const map: Record<string, number> = {}
  for (const row of rows) {
    map[row.chapter_id] = Number(row.progress_percent)
  }
  return map
}
