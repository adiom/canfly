import { dbQuery, dbQueryOne, dbUpdatePartial, withTransaction } from '@/lib/db'
import type { UpdatableColumn } from '@/lib/db'
import type { PoolClient } from 'pg'
import { generateSlug } from '@/lib/slug-utils'
import {
  assertNoActiveChapterLeases,
  lockChapterLeaseRows,
  lockChapterLeaseScopes,
  lockEditionComposition,
  lockReleaseComposition,
} from '@/lib/server/chapter-leases'
import type { CharacterChatAvailabilityInput } from '@/lib/ai/character-chat/availability'
import type { Character } from '@/lib/types'
import type {
  Release,
  ReleaseStatus,
  EditionFormat,
  ReleaseCharacter,
  ReleaseSeries,
  ReleaseCharacterRole,
  ReleaseEvent,
} from '@/lib/releases-types'

const releaseColumns = `
  id, title, slug, description, cover_image, genre,
  release_date::text AS release_date, isbn, authors, annotation, editor_notes,
  view_count, status, show_in_catalog, design_config, created_at, updated_at
`

export async function fetchReleases(options: { status?: string; limit?: number; offset?: number } = {}) {
  return dbQuery<Release>(
    `SELECT ${releaseColumns} FROM releases
     WHERE ($1::release_status IS NULL OR status = $1::release_status)
     ORDER BY created_at DESC
     LIMIT $2 OFFSET $3`,
    [options.status ?? null, options.limit ?? 50, options.offset ?? 0],
  )
}

export async function fetchReleaseById(id: string) {
  return dbQueryOne<Release>(
    `SELECT ${releaseColumns} FROM releases WHERE id = $1 LIMIT 1`,
    [id],
  )
}

export async function fetchReleaseBySlug(slug: string) {
  return dbQueryOne<Release>(
    `SELECT ${releaseColumns} FROM releases WHERE slug = $1 LIMIT 1`,
    [slug],
  )
}

export class ReleaseSlugConflict extends Error {}

/**
 * Создание релиза. Если slug передан явно (Studio), конфликт остаётся ошибкой:
 * автор должен увидеть, что адрес занят. Если slug не передан (MCP), основа
 * генерируется из title, а при конфликте добавляется числовой суффикс.
 */
export async function createRelease(data: Record<string, unknown>, client?: PoolClient) {
  const explicitSlug = typeof data.slug === 'string' ? data.slug.trim() : ''
  const baseSlug = explicitSlug ||
    generateSlug(String(data.title ?? '')).trim() ||
    `release-${Date.now()}`

  const attempts = explicitSlug ? 1 : 20

  for (let attempt = 0; attempt < attempts; attempt++) {
    const slug = attempt === 0 ? baseSlug : `${baseSlug}-${attempt + 1}`
    const sql =
      `INSERT INTO releases (
        title, slug, description, cover_image, genre,
        release_date, isbn, authors, annotation, editor_notes,
        status, show_in_catalog
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8::jsonb, $9, $10,
        $11::release_status, $12
      )
      ON CONFLICT (slug) DO NOTHING
      RETURNING ${releaseColumns}`
    const values = [
      data.title,
      slug,
      data.description ?? null,
      data.cover_image ?? null,
      data.genre ?? null,
      data.release_date ?? null,
      data.isbn ?? null,
      JSON.stringify(data.authors ?? []),
      data.annotation ?? null,
      data.editor_notes ?? null,
      data.status ?? 'draft',
      data.show_in_catalog ?? true,
    ]
    const row = client ? (await client.query<Release>(sql, values)).rows[0] : await dbQueryOne<Release>(sql, values)
    if (row) return row
  }

  throw new ReleaseSlugConflict(`Не удалось подобрать свободный slug для «${baseSlug}»`)
}

export async function createOwnedRelease(userId: string, data: Record<string, unknown>, client?: PoolClient) {
  const insert = async (tx: PoolClient) => {
    const release = await createRelease({ ...data, status: 'draft' }, tx)
    await tx.query(
      `INSERT INTO release_collaborators (release_id, user_id, role) VALUES ($1, $2, 'owner')`,
      [release.id, userId],
    )
    return release
  }
  return client ? insert(client) : withTransaction(insert)
}

export async function getReleaseCollaboratorRole(releaseId: string, userId: string, client?: PoolClient) {
  const sql = `SELECT role FROM release_collaborators WHERE release_id = $1 AND user_id = $2 ${client ? 'FOR SHARE' : ''}`
  type Row = { role: 'owner' | 'editor' | 'viewer' }
  const args = [releaseId, userId]
  const row = client ? (await client.query<Row>(sql, args)).rows[0] : await dbQueryOne<Row>(sql, args)
  return row?.role ?? null
}

const releaseUpdatable: Record<string, UpdatableColumn> = {
  title: { column: 'title' },
  slug: { column: 'slug' },
  description: { column: 'description' },
  cover_image: { column: 'cover_image' },
  genre: { column: 'genre' },
  release_date: { column: 'release_date' },
  isbn: { column: 'isbn' },
  authors: {
    column: 'authors',
    cast: '::jsonb',
    serialize: (value) => JSON.stringify(value ?? []),
  },
  annotation: { column: 'annotation' },
  editor_notes: { column: 'editor_notes' },
  status: { column: 'status', cast: '::release_status' },
  show_in_catalog: { column: 'show_in_catalog' },
}

/** Частичный апдейт: непереданные поля сохраняют текущее значение. */
export async function updateRelease(id: string, data: Record<string, unknown>, client?: PoolClient) {
  return dbUpdatePartial<Release>({
    table: 'releases',
    id,
    data,
    columns: releaseUpdatable,
    returning: releaseColumns,
    client,
  })
}

export async function updateReleaseStatus(id: string, status: string) {
  return dbQueryOne<Release>(
    `UPDATE releases SET status = $2::release_status WHERE id = $1 RETURNING ${releaseColumns}`,
    [id, status],
  )
}

export async function updateReleaseDesign(id: string, config: Record<string, unknown>) {
  return dbQueryOne<Release>(
    `UPDATE releases SET design_config = $2::jsonb WHERE id = $1 RETURNING ${releaseColumns}`,
    [id, JSON.stringify(config)],
  )
}

/** Удаление релиза каскадно удаляет издания и главы — живой lease запрещает его. */
export async function deleteRelease(id: string) {
  await withTransaction(async (client) => {
    await lockReleaseComposition(client, id)
    const { rows: editions } = await client.query<{ id: string }>(
      'SELECT id FROM editions WHERE release_id = $1 ORDER BY id ASC',
      [id],
    )
    for (const edition of editions) {
      await lockEditionComposition(client, edition.id)
    }
    const { rows } = await client.query<{ id: string }>(
      `SELECT c.id FROM chapters c
       JOIN editions e ON e.id = c.edition_id
       WHERE e.release_id = $1
       ORDER BY c.id ASC`,
      [id],
    )
    const chapterIds = rows.map(row => row.id)
    await lockChapterLeaseScopes(client, chapterIds)
    await lockChapterLeaseRows(client, chapterIds)
    await assertNoActiveChapterLeases(client, chapterIds)
    await client.query(
      `SELECT c.id FROM chapters c
       JOIN editions e ON e.id = c.edition_id
       WHERE e.release_id = $1
       ORDER BY c.id ASC
       FOR UPDATE OF c`,
      [id],
    )
    await client.query('DELETE FROM releases WHERE id = $1', [id])
  })
}

// --- Release Characters ---

export async function fetchReleaseCharacters(releaseId: string) {
  return dbQuery<ReleaseCharacter>(
    `SELECT release_id, character_id, role FROM release_characters WHERE release_id = $1`,
    [releaseId],
  )
}

type ReleaseCharacterWithDetails =
  & Pick<ReleaseCharacter, 'role'>
  & Pick<Character, 'id' | 'name' | 'slug' | 'avatar' | 'bio'>
  & CharacterChatAvailabilityInput['character']

export async function fetchReleaseCharactersWithDetails(releaseId: string) {
  // The old page followed the scan order of this release's links. Capture it
  // before the join without defining a new sort order for the links.
  return dbQuery<ReleaseCharacterWithDetails>(
    `WITH links AS MATERIALIZED (
       SELECT character_id, role, row_number() OVER () AS link_position
       FROM release_characters
       WHERE release_id = $1
     )
     SELECT c.id, c.name, c.slug, c.avatar, c.bio,
            c.can_receive_messages, c.reply_mode, c.system_role, links.role
     FROM links
     JOIN characters c ON c.id = links.character_id
     WHERE c.character_type = 'person'
     ORDER BY links.link_position`,
    [releaseId],
  )
}

/**
 * Все релизы, к которым привязан персонаж, с его ролью.
 *
 * Для публичных страниц персонажа (subjectOf) и обратной навигации.
 * Сюда попадают и draft-релизы — если их не фильтровать, прототипы автора
 * утекают в JSON-LD.
 */
export interface CharacterReleaseLink {
  release_id: string
  release_slug: string
  release_title: string
  release_status: ReleaseStatus
  series_slug: string | null
  series_title: string | null
  role: ReleaseCharacterRole
}

export async function fetchReleasesByCharacter(
  characterId: string,
  opts: { onlyPublished?: boolean } = {},
): Promise<CharacterReleaseLink[]> {
  const onlyPublished = opts.onlyPublished ?? true
  return dbQuery<CharacterReleaseLink>(
    `SELECT
       r.id AS release_id,
       r.slug AS release_slug,
       r.title AS release_title,
       r.status AS release_status,
       s.slug AS series_slug,
       s.title AS series_title,
       rc.role
     FROM release_characters rc
     JOIN releases r ON r.id = rc.release_id
     LEFT JOIN release_series rs ON rs.release_id = r.id
     LEFT JOIN series s ON s.id = rs.series_id
      WHERE rc.character_id = $1
        AND ($2::boolean IS FALSE OR r.status = 'published')
      ORDER BY r.release_date DESC NULLS LAST, r.updated_at DESC`,
    [characterId, onlyPublished],
  )
}

/**
 * Все релизы, в которых упоминается место (через release_places).
 */
export async function fetchReleasesByPlace(
  placeId: string,
  opts: { onlyPublished?: boolean } = {},
): Promise<CharacterReleaseLink[]> {
  const onlyPublished = opts.onlyPublished ?? true
  return dbQuery<CharacterReleaseLink>(
    `SELECT
       r.id AS release_id,
       r.slug AS release_slug,
       r.title AS release_title,
       r.status AS release_status,
       s.slug AS series_slug,
       s.title AS series_title,
       rp.role
     FROM release_places rp
     JOIN releases r ON r.id = rp.release_id
     LEFT JOIN release_series rs ON rs.release_id = r.id
     LEFT JOIN series s ON s.id = rs.series_id
     WHERE rp.place_id = $1
       AND ($2::boolean IS FALSE OR r.status = 'published')
     ORDER BY r.release_date DESC NULLS LAST, r.updated_at DESC`,
    [placeId, onlyPublished],
  )
}

export async function setReleaseCharacters(
  releaseId: string,
  characters: { character_id: string; role: ReleaseCharacterRole }[],
) {
  // DELETE + INSERT в одной транзакции — иначе при конкурентной записи
  // можно потерять данные в окне между запросами.
  await withTransaction(async (client) => {
    await client.query('DELETE FROM release_characters WHERE release_id = $1', [releaseId])
    if (characters.length === 0) return

    const values = characters.map((_, i) => `($1, $${i * 2 + 2}::uuid, $${i * 2 + 3}::release_character_role)`).join(', ')
    const params: unknown[] = [releaseId]
    for (const c of characters) {
      params.push(c.character_id, c.role)
    }

    await client.query(
      `INSERT INTO release_characters (release_id, character_id, role) VALUES ${values}
       ON CONFLICT DO NOTHING`,
      params,
    )
  })
}

// --- Release Series ---

export async function fetchReleaseSeries(releaseId: string) {
  return dbQuery<ReleaseSeries>(
    `SELECT release_id, series_id, phase_number FROM release_series WHERE release_id = $1`,
    [releaseId],
  )
}

export async function setReleaseSeries(
  releaseId: string,
  series: { series_id: string; phase_number: number | null }[],
) {
  // Атомарная перезапись связей (см. setReleaseCharacters).
  await withTransaction(async (client) => {
    await client.query('DELETE FROM release_series WHERE release_id = $1', [releaseId])
    if (series.length === 0) return

    const values = series.map((_, i) => `($1, $${i * 2 + 2}::uuid, $${i * 2 + 3})`).join(', ')
    const params: unknown[] = [releaseId]
    for (const s of series) {
      params.push(s.series_id, s.phase_number)
    }

    await client.query(
      `INSERT INTO release_series (release_id, series_id, phase_number) VALUES ${values}
       ON CONFLICT DO NOTHING`,
      params,
    )
  })
}

export async function listReleasesByAuthor(userId: string) {
  return dbQuery<Release>(
    `SELECT ${releaseColumns} FROM releases r
     JOIN release_collaborators rc ON rc.release_id = r.id
     WHERE rc.user_id = $1
     ORDER BY r.updated_at DESC`,
    [userId],
  )
}

export async function listAllReleases() {
  return dbQuery<Release>(
    `SELECT ${releaseColumns} FROM releases r
     ORDER BY r.updated_at DESC`,
  )
}

type ReleaseWithEditionsMeta = Release & { formats: EditionFormat[]; edition_count: number }

const editionsMetaSelect = `
  COALESCE(
    json_agg(DISTINCT e.format) FILTER (WHERE e.format IS NOT NULL AND e.status != 'archived'),
    '[]'::json
  ) AS formats,
  (COUNT(e.id) FILTER (WHERE e.status != 'archived'))::integer AS edition_count
`

export async function listAllReleasesWithEditions() {
  return dbQuery<ReleaseWithEditionsMeta>(
    `SELECT r.id, r.title, r.slug, r.description, r.cover_image, r.genre,
            r.release_date, r.isbn, r.authors, r.annotation, r.editor_notes,
            r.view_count, r.status, r.show_in_catalog, r.design_config, r.created_at, r.updated_at,
            ${editionsMetaSelect}
     FROM releases r
     LEFT JOIN editions e ON e.release_id = r.id
     GROUP BY r.id
     ORDER BY r.updated_at DESC`,
  )
}

export async function listReleasesByAuthorWithEditions(userId: string) {
  return dbQuery<ReleaseWithEditionsMeta>(
    `SELECT r.id, r.title, r.slug, r.description, r.cover_image, r.genre,
            r.release_date, r.isbn, r.authors, r.annotation, r.editor_notes,
            r.view_count, r.status, r.show_in_catalog, r.design_config, r.created_at, r.updated_at,
            ${editionsMetaSelect}
     FROM releases r
     JOIN release_collaborators rc ON rc.release_id = r.id
     LEFT JOIN editions e ON e.release_id = r.id
     WHERE rc.user_id = $1
     GROUP BY r.id
     ORDER BY r.updated_at DESC`,
    [userId],
  )
}

// --- Releases with edition formats (catalog) ---

export async function fetchReleasesWithEditions(opts: { status?: ReleaseStatus } = {}) {
  return dbQuery<Release & { formats: EditionFormat[] }>(
    `SELECT r.id, r.title, r.slug, r.description, r.cover_image, r.genre,
            r.release_date, r.isbn, r.authors, r.annotation, r.editor_notes,
            r.view_count, r.status, r.show_in_catalog, r.design_config, r.created_at, r.updated_at,
            COALESCE(
              json_agg(DISTINCT e.format) FILTER (WHERE e.format IS NOT NULL),
              '[]'::json
            ) AS formats
     FROM releases r
     LEFT JOIN editions e ON e.release_id = r.id AND e.status = 'published'
     WHERE r.status = $1::release_status
     GROUP BY r.id
     ORDER BY r.release_date DESC NULLS LAST, r.created_at DESC`,
    [opts.status ?? 'published'],
  )
}

// --- Paginated releases listing (Feature #11) ---

export interface ReleasesPage {
  items: (Release & { formats: EditionFormat[] })[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}

/**
 * Серверная пагинация + фильтр по формату издания.
 *
 * @param format — 'all' | 'audiobook' (→ audiobook+audiorelease) | конкретный EditionFormat
 * Фильтр применяется в SQL через EXISTS-подзапрос, COUNT — отдельным запросом.
 * `formats`-массив карточки всё равно содержит ВСЕ опубликованные форматы релиза.
 *
 * КОНТРАКТ КАТАЛОГА: это единственный листинг страницы /releases, поэтому
 * релизы с show_in_catalog = false не выдаются никогда (ни в COUNT, ни в items).
 * Остальные листинги пакета (search, sitemap, события на главной, серии,
 * персонажи) и прямые ссылки /release/[slug] этот флаг не проверяют.
 * Отключающего параметра нет намеренно: если появится потребитель полного
 * каталога, вводить отдельную опцию, а не удалять фильтр.
 */
export async function fetchReleasesPage(opts: {
  status?: ReleaseStatus
  format?: 'all' | EditionFormat
  page?: number
  pageSize?: number
} = {}): Promise<ReleasesPage> {
  const status: ReleaseStatus = opts.status ?? 'published'
  const requestedPage = Math.max(1, opts.page ?? 1)
  const pageSize = Math.max(1, Math.min(96, opts.pageSize ?? 24))

  // 'audiobook' категория включает и audiorelease (см. старый клиентский фильтр)
  let formatArray: EditionFormat[] | null = null
  if (opts.format && opts.format !== 'all') {
    formatArray =
      opts.format === 'audiobook' ? ['audiobook', 'audiorelease'] : [opts.format]
  }

  // Сначала COUNT — чтобы clamp'нуть page до запроса items.
  // Иначе ?page=999 при totalPages=1 вернёт пустой результат.
  const countRow = await dbQueryOne<{ total: number }>(
    `SELECT COUNT(*)::int AS total
     FROM releases r
     WHERE r.status = $1::release_status
       AND r.show_in_catalog
       AND ($2::edition_format[] IS NULL OR EXISTS (
            SELECT 1 FROM editions e2
            WHERE e2.release_id = r.id
              AND e2.status = 'published'
              AND e2.format = ANY($2::edition_format[])
       ))`,
    [status, formatArray],
  )

  const total = countRow?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const page = Math.min(requestedPage, totalPages)
  const offset = (page - 1) * pageSize

  // EXISTS-подзапрос фильтрует релизы, имеющие хотя бы одно опубликованное издание
  // нужного формата. LEFT JOIN сохраняет форматы карточки (все опубликованные).
  const items = await dbQuery<Release & { formats: EditionFormat[] }>(
    `SELECT r.id, r.title, r.slug, r.description, r.cover_image, r.genre,
            r.release_date, r.isbn, r.authors, r.annotation, r.editor_notes,
            r.view_count, r.status, r.show_in_catalog, r.design_config, r.created_at, r.updated_at,
            COALESCE(
              json_agg(DISTINCT e.format) FILTER (WHERE e.format IS NOT NULL),
              '[]'::json
            ) AS formats
     FROM releases r
     LEFT JOIN editions e ON e.release_id = r.id AND e.status = 'published'
     WHERE r.status = $1::release_status
       AND r.show_in_catalog
       AND ($2::edition_format[] IS NULL OR EXISTS (
            SELECT 1 FROM editions e2
            WHERE e2.release_id = r.id
              AND e2.status = 'published'
              AND e2.format = ANY($2::edition_format[])
       ))
     GROUP BY r.id
     ORDER BY r.release_date DESC NULLS LAST, r.created_at DESC
     LIMIT $3 OFFSET $4`,
    [status, formatArray, pageSize, offset],
  )

  return {
    items,
    total,
    page,
    pageSize,
    totalPages,
  }
}

// --- Release Events (HomeIssuesSection) ---

export async function fetchRecentReleaseEvents(limit = 8) {
  return dbQuery<ReleaseEvent>(
    `
    WITH latest_chapter AS (
      SELECT DISTINCT ON (r.id)
             r.id AS release_id,
             c.id AS chapter_id, c.title AS chapter_title, c.chapter_index,
             COALESCE(c.published_at, c.created_at) AS chapter_at,
             e.format, e.quality_tier, e.id AS edition_id, e.slug AS edition_slug
      FROM releases r
      JOIN editions e ON e.release_id = r.id AND e.status = 'published'
      JOIN chapters c ON c.edition_id = e.id AND c.status = 'published'
      WHERE r.status = 'published'
      ORDER BY r.id, COALESCE(c.published_at, c.created_at) DESC
    ),
    latest_edition AS (
      SELECT DISTINCT ON (release_id)
             release_id, id AS edition_id, slug AS edition_slug, format, quality_tier, created_at
      FROM editions
      WHERE status = 'published'
      ORDER BY release_id, created_at DESC
    ),
    ranked AS (
      SELECT
             CASE WHEN lc.chapter_id IS NOT NULL THEN 'new_chapter' ELSE 'new_edition' END AS event_type,
             r.id AS release_id, r.title AS release_title, r.slug AS release_slug, r.cover_image,
             COALESCE(lc.edition_id, le.edition_id) AS edition_id,
             COALESCE(lc.edition_slug, le.edition_slug) AS edition_slug,
             COALESCE(lc.format, le.format) AS format,
             COALESCE(lc.quality_tier, le.quality_tier) AS quality_tier,
             lc.chapter_title,
             lc.chapter_index,
             (SELECT COUNT(*)::int FROM chapters c
              JOIN editions e2 ON e2.id = c.edition_id
              WHERE e2.release_id = r.id AND c.status = 'published') AS new_chapters_count,
             (SELECT COUNT(*)::int FROM editions e3
              WHERE e3.release_id = r.id AND e3.status = 'published') AS new_editions_count,
             COALESCE(lc.chapter_at, le.created_at) AS event_at,
             ROW_NUMBER() OVER (
               PARTITION BY r.id
               ORDER BY COALESCE(lc.chapter_at, le.created_at) DESC NULLS LAST
             ) AS rn
      FROM releases r
      LEFT JOIN latest_chapter lc ON lc.release_id = r.id
      LEFT JOIN latest_edition le ON le.release_id = r.id
      WHERE r.status = 'published'
    )
    SELECT event_type, release_id, release_title, release_slug, cover_image,
           edition_id, edition_slug, format, quality_tier,
           chapter_title, chapter_index, new_chapters_count, new_editions_count, event_at
    FROM ranked
    WHERE rn = 1
    ORDER BY event_at DESC NULLS LAST
    LIMIT $1
    `,
    [limit],
  )
}
