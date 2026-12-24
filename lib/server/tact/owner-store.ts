import 'server-only'

import type { PoolClient } from 'pg'
import { dbQueryOne } from '@/lib/db'
import { configuredTactOwner } from '@/lib/tact/access'

export interface TactOwner {
  workspaceId: string
  userId: string
  timezone: string
}

export async function findTactOwner(sessionUserId: unknown, client?: PoolClient): Promise<TactOwner | null> {
  const userId = configuredTactOwner(process.env.CANFLY_TACT_OWNER_ID, sessionUserId)
  if (!userId) return null

  const query = `
    SELECT w.id AS "workspaceId", w.owner_user_id AS "userId", w.timezone
    FROM public.tact_workspaces w
    JOIN public.users u ON u.id = w.owner_user_id
    WHERE w.owner_user_id = $1 AND w.enabled AND u.is_admin AND NOT u.is_deleted
  `
  // Один порядок блокировок для всех команд пространства, включая изменения графа.
  if (client) {
    const { rows } = await client.query<TactOwner>(`${query} FOR UPDATE OF w FOR SHARE OF u`, [userId])
    return rows[0] ?? null
  }
  return dbQueryOne<TactOwner>(query, [userId])
}
