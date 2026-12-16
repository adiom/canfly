import { dbQuery, dbQueryOne, withTransaction } from '@/lib/db'
import { portraitPageSize, type CharacterPortrait } from '@/lib/schemas/character-portrait'

const portraitFields = `id, prompt, image_url AS "imageUrl", created_at AS "createdAt",
  CASE WHEN status = 'pending' AND created_at < now() - interval '2 minutes'
    THEN 'unknown' ELSE status END AS status`

type PortraitRow = Omit<CharacterPortrait, 'createdAt'> & { createdAt: Date }

function toPortrait(row: PortraitRow): CharacterPortrait {
  return { ...row, createdAt: row.createdAt.toISOString() }
}

export async function readPortraitPrompt(characterId: string) {
  const row = await dbQueryOne<{ prompt: string }>(
    'SELECT prompt FROM character_portrait_settings WHERE character_id = $1', [characterId],
  )
  return row?.prompt ?? ''
}

export async function savePortraitPrompt(characterId: string, prompt: string) {
  if (!prompt) {
    await dbQuery('DELETE FROM character_portrait_settings WHERE character_id = $1', [characterId])
    return
  }
  await dbQuery(`INSERT INTO character_portrait_settings (character_id, prompt) VALUES ($1, $2)
    ON CONFLICT (character_id) DO UPDATE SET prompt = EXCLUDED.prompt`, [characterId, prompt])
}

export async function listPortraits(characterId: string, before?: string) {
  const rows = await dbQuery<PortraitRow>(`SELECT ${portraitFields} FROM character_portraits
    WHERE character_id = $1 AND ($2::uuid IS NULL OR (created_at, id) < (
      SELECT created_at, id FROM character_portraits WHERE id = $2 AND character_id = $1
    )) ORDER BY created_at DESC, id DESC LIMIT $3`, [characterId, before ?? null, portraitPageSize + 1])
  return {
    items: rows.slice(0, portraitPageSize).map(toPortrait),
    next: rows.length > portraitPageSize ? rows[portraitPageSize - 1].id : null,
  }
}

export async function claimPortrait(characterId: string, userId: string, requestId: string, prompt: string) {
  return withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`character-portraits:${userId}`])
    const existing = await client.query<PortraitRow>(`SELECT ${portraitFields} FROM character_portraits
      WHERE id = $1 AND character_id = $2 AND requested_by = $3 AND prompt = $4`,
    [requestId, characterId, userId, prompt])
    if (existing.rows[0]) return { kind: 'existing', portrait: toPortrait(existing.rows[0]) } as const

    if (!(await client.query('SELECT 1 FROM characters WHERE id = $1', [characterId])).rowCount) {
      return { kind: 'missing' } as const
    }
    const quota = await client.query<{ hits: number }>(`SELECT count(*)::int AS hits FROM character_portraits
      WHERE requested_by = $1 AND created_at >= now() - interval '1 hour'`, [userId])
    if (quota.rows[0].hits >= 5) return { kind: 'limited' } as const

    const inserted = await client.query(`INSERT INTO character_portraits (id, character_id, requested_by, prompt)
      VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING`, [requestId, characterId, userId, prompt])
    return inserted.rowCount ? { kind: 'claimed' } as const : { kind: 'conflict' } as const
  })
}

export async function finishPortrait(requestId: string, result: Pick<CharacterPortrait, 'status' | 'imageUrl'>) {
  const row = await dbQueryOne<PortraitRow>(`UPDATE character_portraits SET status = $2, image_url = $3
    WHERE id = $1 AND status = 'pending' RETURNING ${portraitFields}`, [requestId, result.status, result.imageUrl])
  return row ? toPortrait(row) : null
}

export async function updatePortraitAvatar(characterId: string, expected: string | null,
  source: { avatar: string | null } | { portraitId: string }) {
  if ('avatar' in source) {
    return dbQueryOne<{ avatar: string | null }>(`UPDATE characters SET avatar = $3, updated_at = now()
      WHERE id = $1 AND avatar IS NOT DISTINCT FROM $2 RETURNING avatar`, [characterId, expected, source.avatar])
  }
  return dbQueryOne<{ avatar: string }>(`UPDATE characters AS character SET avatar = portrait.image_url, updated_at = now()
    FROM character_portraits AS portrait WHERE character.id = $1 AND character.avatar IS NOT DISTINCT FROM $2
      AND portrait.id = $3 AND portrait.character_id = character.id AND portrait.status = 'ready'
    RETURNING character.avatar`, [characterId, expected, source.portraitId])
}
