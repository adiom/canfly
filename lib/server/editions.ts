import { dbQuery, dbQueryOne, dbUpdatePartial, withTransaction } from '@/lib/db'
import type { UpdatableColumn } from '@/lib/db'
import type { PoolClient } from 'pg'
import {
  assertNoActiveChapterLeases,
  lockChapterLeaseRows,
  lockChapterLeaseScopes,
  lockEditionComposition,
  lockReleaseComposition,
} from '@/lib/server/chapter-leases'
import type {
  Edition,
  EditionCreateInput,
  EditionUpdateInput,
  EditionWithRelease,
} from '@/lib/releases-types'

const editionColumns = `
  id, release_id, format, platform, external_url, artwork_url,
  slug, status, is_primary, quality_tier, created_at, updated_at
`

export async function fetchEditionsByRelease(releaseId: string) {
  return dbQuery<Edition>(
    `SELECT ${editionColumns} FROM editions
     WHERE release_id = $1
     ORDER BY created_at ASC`,
    [releaseId],
  )
}

/** One database round-trip for editions and published chapter counts on a release page.
 * Keep the existing edition ordering and all edition columns unchanged.
 * A correlated count uses the edition_id filter, avoiding a whole-site chapter aggregate.
 */
export async function fetchEditionsWithPublishedChapterCounts(releaseId: string) {
  return dbQuery<(Edition & { published_chapter_count: number })>(
    `SELECT
       e.id, e.release_id, e.format, e.platform, e.external_url, e.artwork_url,
       e.slug, e.status, e.is_primary, e.quality_tier, e.created_at, e.updated_at,
       (SELECT COUNT(*)::integer FROM chapters c
        WHERE c.edition_id = e.id AND c.status = 'published') AS published_chapter_count
     FROM editions e
     WHERE e.release_id = $1
     ORDER BY e.created_at ASC`,
    [releaseId],
  )
}

export async function fetchReleaseChapterCounts(releaseId: string): Promise<Record<string, number>> {
  const rows = await dbQuery<{ edition_id: string; chapter_count: number }>(
    `SELECT c.edition_id, COUNT(*)::integer AS chapter_count
     FROM chapters c JOIN editions e ON e.id = c.edition_id
     WHERE e.release_id = $1 AND c.status = 'published'
     GROUP BY c.edition_id`,
    [releaseId],
  )
  return Object.fromEntries(rows.map(row => [row.edition_id, row.chapter_count]))
}

export async function fetchEditionById(id: string) {
  return dbQueryOne<Edition>(
    `SELECT ${editionColumns} FROM editions WHERE id = $1 LIMIT 1`,
    [id],
  )
}

export async function fetchEditionBySlug(slug: string) {
  return dbQueryOne<Edition>(
    `SELECT ${editionColumns} FROM editions WHERE slug = $1 LIMIT 1`,
    [slug],
  )
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Издание по UUID или по слагу. Проверка формата обязательна: Postgres бросает
 * `invalid input syntax for type uuid` на неподходящей строке, поэтому запрос
 * по id со слагом отдал бы 500 вместо 404.
 */
export async function fetchEditionByIdOrSlug(idOrSlug: string) {
  return UUID_PATTERN.test(idOrSlug)
    ? fetchEditionById(idOrSlug)
    : fetchEditionBySlug(idOrSlug)
}

// --- Сквозные списки для Studio ---

const editionWithReleaseSelect = `
  e.id, e.release_id, e.format, e.platform, e.external_url, e.artwork_url,
  e.slug, e.status, e.is_primary, e.quality_tier, e.created_at, e.updated_at,
  r.title AS release_title, r.slug AS release_slug, r.status AS release_status,
  (COUNT(c.id))::integer AS chapter_count
`

const editionWithReleaseGroupBy = `
  GROUP BY e.id, e.release_id, e.format, e.platform, e.external_url, e.artwork_url,
           e.slug, e.status, e.is_primary, e.quality_tier, e.created_at, e.updated_at,
           r.title, r.slug, r.status
  ORDER BY e.updated_at DESC
`

export async function listAllEditionsWithRelease() {
  return dbQuery<EditionWithRelease>(
    `SELECT ${editionWithReleaseSelect}
     FROM editions e
     JOIN releases r ON r.id = e.release_id
     LEFT JOIN chapters c ON c.edition_id = e.id
     ${editionWithReleaseGroupBy}`,
  )
}

/**
 * Издания релизов, где пользователь состоит коллаборатором. Ограничение по
 * `release_collaborators` — та же граница, что у `listReleasesByAuthorWithEditions`:
 * список не отдаёт чужие издания даже без отдельной проверки владения.
 */
export async function listEditionsByAuthorWithRelease(userId: string) {
  return dbQuery<EditionWithRelease>(
    `SELECT ${editionWithReleaseSelect}
     FROM editions e
     JOIN releases r ON r.id = e.release_id
     JOIN release_collaborators rc ON rc.release_id = r.id AND rc.user_id = $1
     LEFT JOIN chapters c ON c.edition_id = e.id
     ${editionWithReleaseGroupBy}`,
    [userId],
  )
}

// --- Мутации ---

const MAX_SLUG_ATTEMPTS = 50

export class EditionSlugConflict extends Error {}

/**
 * Слаг издания собирается из слага релиза: `{release-slug}-0`, `-1`, `-2`… .
 * Раньше база слага не зависела от релиза (`web-book`, `comic`), а уникальность
 * глобальная — поэтому копился хвост `web-book-2/3/…`, а MCP-тул без слага
 * плодил публичные адреса вида `/vvvvv/edition-7`.
 *
 * Вставка с подбором слага. `ON CONFLICT (slug) DO NOTHING` делает попытку
 * атомарной: параллельное создание изданий одного релиза больше не роняет
 * запрос через unique_violation, а просто берёт следующий номер.
 */
export async function createEdition(data: EditionCreateInput, options: { client?: PoolClient; exactSlug?: boolean } = {}) {
  const explicitSlug = data.slug?.trim()
  const insert = async (client: PoolClient) => {
    // deleteRelease держит тот же lock: новое издание не появится между
    // проверкой полного состава релиза и удалением.
    await lockReleaseComposition(client, data.release_id)

    const generated = explicitSlug ? null : (await client.query<{ slug: string; count: number }>(
      `SELECT r.slug, (SELECT count(*)::integer FROM editions WHERE release_id = r.id) AS count
       FROM releases r WHERE r.id = $1`, [data.release_id],
    )).rows[0]
    const baseSlug = explicitSlug || generated?.slug
    if (!baseSlug) throw new Error('Релиз не найден')
    const startIndex = generated?.count ?? 0

    for (let attempt = 0; attempt < (explicitSlug && options.exactSlug ? 1 : MAX_SLUG_ATTEMPTS); attempt++) {
      const candidate = explicitSlug && attempt === 0
        ? explicitSlug
        : `${baseSlug}-${startIndex + attempt}`

      const { rows: [inserted] } = await client.query<Edition>(
        `INSERT INTO editions (release_id, format, platform, external_url, artwork_url, slug, status, is_primary, quality_tier)
         VALUES ($1, $2::edition_format, $3, $4, $5, $6, $7::edition_status, $8, $9)
         ON CONFLICT (slug) DO NOTHING
         RETURNING ${editionColumns}`,
        [
          data.release_id,
          data.format ?? 'book',
          data.platform ?? null,
          data.external_url ?? null,
          data.artwork_url ?? null,
          candidate,
          data.status ?? 'draft',
          data.is_primary ?? false,
          data.quality_tier ?? 'standard',
        ],
      )
      if (inserted) return inserted
    }

    throw new EditionSlugConflict(`Не удалось подобрать слаг издания для «${baseSlug}»`)
  }
  return options.client ? insert(options.client) : withTransaction(insert)
}

/**
 * Подбор свободного слага для явного переименования из настроек издания:
 * автор задаёт основу руками, а числовой суффикс добавляется при конфликте.
 */
async function makeUniqueEditionSlugGlobal(baseSlug: string, excludeId?: string): Promise<string> {
  const existing = await dbQuery<{ slug: string }>(
    `SELECT slug FROM editions
     WHERE (slug = $1 OR slug LIKE $2) AND ($3::uuid IS NULL OR id <> $3::uuid)`,
    [baseSlug, `${baseSlug}-%`, excludeId ?? null],
  )
  const used = new Set(existing.map(e => e.slug))
  if (!used.has(baseSlug)) return baseSlug

  for (let i = 2; i < MAX_SLUG_ATTEMPTS; i++) {
    const candidate = `${baseSlug}-${i}`
    if (!used.has(candidate)) return candidate
  }
  throw new Error(`Не удалось подобрать слаг издания для «${baseSlug}»`)
}

/**
 * Колонки, которые разрешено менять через updateEdition. Ключ отсутствует в
 * data — колонка не участвует в UPDATE.
 */
const editionUpdatable: Record<string, UpdatableColumn> = {
  format: { column: 'format', cast: '::edition_format' },
  platform: { column: 'platform' },
  external_url: { column: 'external_url' },
  artwork_url: { column: 'artwork_url' },
  slug: { column: 'slug' },
  status: { column: 'status', cast: '::edition_status' },
  is_primary: { column: 'is_primary' },
  quality_tier: { column: 'quality_tier' },
}

/**
 * Частичный апдейт: перезаписываются только переданные поля. Раньше запрос
 * выставлял все колонки сразу, поэтому сохранение настроек издания (где
 * is_primary не передаётся) сбрасывало флаг основного издания в false.
 */
export async function updateEdition(id: string, data: EditionUpdateInput, options: { client?: PoolClient; exactSlug?: boolean } = {}) {
  const patch: EditionUpdateInput = { ...data }

  const requestedSlug = data.slug?.trim()
  if (requestedSlug && options.exactSlug) {
    patch.slug = requestedSlug
  } else if (requestedSlug) {
    const current = await fetchEditionById(id)
    if (!current) throw new Error('Edition not found')
    patch.slug = requestedSlug === current.slug
      ? undefined
      : await makeUniqueEditionSlugGlobal(requestedSlug, id)
  } else {
    delete patch.slug
  }

  return dbUpdatePartial<Edition>({
    table: 'editions',
    id,
    data: patch as Record<string, unknown>,
    columns: editionUpdatable,
    returning: editionColumns,
    client: options.client,
  })
}

export async function updateEditionStatus(id: string, status: string) {
  return dbQueryOne<Edition>(
    `UPDATE editions SET status = $2::edition_status WHERE id = $1 RETURNING ${editionColumns}`,
    [id, status],
  )
}

/**
 * Удаление издания каскадно удаляет главы. Живой lease запрещает удаление:
 * иначе активная вкладка потеряла бы текст в обход блокировки.
 */
export async function deleteEdition(id: string) {
  await withTransaction(async (client) => {
    const { rows: [edition] } = await client.query<{ release_id: string }>(
      'SELECT release_id FROM editions WHERE id = $1',
      [id],
    )
    if (!edition) return

    await lockReleaseComposition(client, edition.release_id)
    await lockEditionComposition(client, id)
    const { rows } = await client.query<{ id: string }>(
      'SELECT id FROM chapters WHERE edition_id = $1 ORDER BY id ASC',
      [id],
    )
    const chapterIds = rows.map(row => row.id)
    await lockChapterLeaseScopes(client, chapterIds)
    await lockChapterLeaseRows(client, chapterIds)
    await assertNoActiveChapterLeases(client, chapterIds)
    await client.query(
      'SELECT id FROM chapters WHERE edition_id = $1 ORDER BY id ASC FOR UPDATE',
      [id],
    )
    await client.query('DELETE FROM editions WHERE id = $1', [id])
  })
}
