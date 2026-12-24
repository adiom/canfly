import 'server-only'

import type { PoolClient } from 'pg'
import type { TactTaskStatus } from '@/lib/tact/types'

export async function dependencyStatuses(client: PoolClient, workspaceId: string, taskId: string) {
  const { rows } = await client.query<{ status: TactTaskStatus }>(
    `SELECT t.status FROM public.tact_task_dependencies d
     JOIN public.tact_tasks t ON (t.workspace_id, t.id) = (d.workspace_id, d.requires_task_id)
     WHERE d.workspace_id = $1 AND d.task_id = $2`,
    [workspaceId, taskId],
  )
  return rows.map(({ status }) => status)
}

export async function wouldCreateCycle(client: PoolClient, workspaceId: string, taskId: string, requiresId: string) {
  const { rows } = await client.query<{ cycle: boolean }>(
    `WITH RECURSIVE ancestors(id) AS (
       SELECT $3::uuid
       UNION
       SELECT d.requires_task_id FROM public.tact_task_dependencies d
       JOIN ancestors a ON a.id = d.task_id
       WHERE d.workspace_id = $1
     )
     SELECT EXISTS(SELECT 1 FROM ancestors WHERE id = $2) AS cycle`,
    [workspaceId, taskId, requiresId],
  )
  return rows[0].cycle
}
