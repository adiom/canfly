import type { PoolClient } from 'pg'
import { dbQuery, dbQueryOne, withTransaction } from '@/lib/db'
import type { Edition, Release } from '@/lib/releases-types'
import type { EditionCreate, EditionPatch, ReleaseCreate, ReleasePageInput, ReleasePatch } from '@/lib/schemas/release-api'
import { STUDIO_READ_WRITE } from '@/lib/schemas/studio-oauth'
import { canOpenEdition } from '@/lib/utils/editions'
import { lockReleaseComposition } from '@/lib/server/chapter-leases'
import { createEdition, updateEdition } from '@/lib/server/editions'
import { createOwnedRelease, getReleaseCollaboratorRole, updateRelease } from '@/lib/server/releases'
import { authenticateStudioToken } from '@/lib/server/studio-oauth'

export class ReleaseApiError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code) }
}

const releaseFields = `r.id, r.title, r.slug, r.description, r.annotation, r.cover_image,
  r.genre, r.isbn, r.release_date::text AS release_date, r.authors, r.status, r.show_in_catalog`
const editionFields = `e.id, e.release_id, e.slug, e.format, e.platform, e.external_url, e.artwork_url,
  e.status, e.quality_tier, e.is_primary`
const publishedChapter = `EXISTS (SELECT 1 FROM chapters WHERE edition_id = e.id AND status = 'published')`
const ownerFilter = `EXISTS (SELECT 1 FROM release_collaborators rc
  WHERE rc.release_id = r.id AND rc.user_id = $1 AND rc.role = 'owner')`

function displayAuthors(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || !('name' in entry) || typeof entry.name !== 'string') return []
    return [{ name: entry.name, role: 'role' in entry && typeof entry.role === 'string' ? entry.role : '' }]
  })
}

export function releaseDto(row: Release, owned: boolean) {
  const { id, title, slug, description, annotation, cover_image, genre, isbn, release_date, status, show_in_catalog } = row
  return {
    id, title, slug, description, annotation, cover_image, genre, isbn, release_date, status,
    authors: displayAuthors(row.authors),
    ...(owned ? { show_in_catalog } : { path: `/release/${encodeURIComponent(slug)}` }),
  }
}

export function editionDto(row: Edition, owned: boolean) {
  const { id, release_id, slug, format, platform, status, quality_tier, is_primary } = row
  return {
    id, release_id, slug, format, platform, status, quality_tier, is_primary,
    ...(owned ? { external_url: row.external_url, artwork_url: row.artwork_url } : { path: `/vvvvv/${encodeURIComponent(slug)}` }),
  }
}

function pageOf<Row extends { id: string }, Item>(rows: Row[], limit: number, project: (row: Row) => Item | null) {
  const page = rows.slice(0, limit)
  return {
    items: page.flatMap(row => project(row) ?? []),
    next_cursor: rows.length > limit ? Buffer.from(page[limit - 1].id).toString('base64url') : null,
  }
}

export async function listApiReleases(userId: string | null, page: ReleasePageInput) {
  const rows = await dbQuery<Release>(
    `SELECT ${releaseFields} FROM releases r
     WHERE (($1::uuid IS NULL AND r.status = 'published' AND r.show_in_catalog) OR ${ownerFilter})
       AND ($2::uuid IS NULL OR r.id > $2)
     ORDER BY r.id LIMIT $3`,
    [userId, page.cursor, page.limit + 1],
  )
  return pageOf(rows, page.limit, row => releaseDto(row, !!userId))
}

export async function getApiRelease(id: string, userId: string | null) {
  const row = await dbQueryOne<Release>(
    `SELECT ${releaseFields} FROM releases r
     WHERE r.id = $2 AND (($1::uuid IS NULL AND r.status = 'published') OR ${ownerFilter})`,
    [userId, id],
  )
  return row ? releaseDto(row, !!userId) : null
}

type EditionCandidate = Edition & { has_published_chapter: boolean }

function visibleEdition(row: EditionCandidate, userId: string | null) {
  return userId || canOpenEdition(row, Number(row.has_published_chapter)) ? editionDto(row, !!userId) : null
}

export async function listApiEditions(releaseId: string, userId: string | null, page: ReleasePageInput) {
  const rows = await dbQuery<EditionCandidate | { id: null }>(
    `SELECT candidates.* FROM releases r
     LEFT JOIN LATERAL (
       SELECT ${editionFields}, ${publishedChapter} AS has_published_chapter FROM editions e
       WHERE e.release_id = r.id AND ($3::uuid IS NULL OR e.id > $3)
         AND ($1::uuid IS NOT NULL OR (e.status = 'published' AND CASE e.format
           WHEN 'digital' THEN e.external_url IS NOT NULL
           WHEN 'artwork' THEN COALESCE(e.artwork_url, '') <> ''
           ELSE ${publishedChapter} END))
       ORDER BY e.id LIMIT $4
     ) candidates ON TRUE
     WHERE r.id = $2 AND (($1::uuid IS NULL AND r.status = 'published') OR ${ownerFilter})
     ORDER BY candidates.id`,
    [userId, releaseId, page.cursor, page.limit + 1],
  )
  if (!rows.length) return null
  return pageOf(rows.filter(row => row.id !== null), page.limit, row => visibleEdition(row, userId))
}

export async function getApiEdition(id: string, userId: string | null, releaseId: string | null) {
  const row = await dbQueryOne<EditionCandidate>(
    `SELECT ${editionFields}, ${publishedChapter} AS has_published_chapter
     FROM editions e JOIN releases r ON r.id = e.release_id
     WHERE e.id = $2 AND ($3::uuid IS NULL OR r.id = $3)
       AND (($1::uuid IS NULL AND r.status = 'published' AND e.status = 'published') OR ${ownerFilter})`,
    [userId, id, releaseId],
  )
  return row ? visibleEdition(row, userId) : null
}

async function lockOwnedDraft(client: PoolClient, userId: string, releaseId: string) {
  await lockReleaseComposition(client, releaseId)
  const { rows: [release] } = await client.query<{ status: string }>(
    'SELECT status FROM releases WHERE id = $1 FOR UPDATE', [releaseId],
  )
  if (!release || await getReleaseCollaboratorRole(releaseId, userId, client) !== 'owner') {
    throw new ReleaseApiError(404, 'not_found')
  }
  if (release.status !== 'draft') throw new ReleaseApiError(409, 'draft_required')
}

export type DraftMutation =
  | { kind: 'createRelease'; data: ReleaseCreate }
  | { kind: 'patchRelease'; releaseId: string; data: ReleasePatch }
  | { kind: 'createEdition'; releaseId: string; data: EditionCreate }
  | { kind: 'patchEdition'; releaseId: string; editionId: string; data: EditionPatch }

export async function mutateApiDraft(token: string, operation: DraftMutation) {
  return withTransaction(async client => {
    const user = await authenticateStudioToken(token, client)
    if (!user) throw new ReleaseApiError(401, 'invalid_token')
    if (user.scope !== STUDIO_READ_WRITE) throw new ReleaseApiError(403, 'insufficient_scope')
    if (operation.kind === 'createRelease') return releaseDto(await createOwnedRelease(user.id, operation.data, client), true)

    await lockOwnedDraft(client, user.id, operation.releaseId)
    if (operation.kind === 'patchRelease') {
      const release = await updateRelease(operation.releaseId, operation.data, client)
      if (!release) throw new ReleaseApiError(404, 'not_found')
      return releaseDto(release, true)
    }
    if (operation.kind === 'createEdition') {
      return editionDto(await createEdition({ ...operation.data, release_id: operation.releaseId }, { client, exactSlug: true }), true)
    }
    const { rows: [edition] } = await client.query<{ status: string }>(
      'SELECT status FROM editions WHERE id = $1 AND release_id = $2 FOR UPDATE', [operation.editionId, operation.releaseId],
    )
    if (!edition) throw new ReleaseApiError(404, 'not_found')
    if (edition.status !== 'draft') throw new ReleaseApiError(409, 'draft_required')
    const updated = await updateEdition(operation.editionId, operation.data, { client, exactSlug: true })
    if (!updated) throw new ReleaseApiError(404, 'not_found')
    return editionDto(updated, true)
  })
}
