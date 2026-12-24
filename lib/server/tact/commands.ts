import 'server-only'

import { createHash } from 'node:crypto'
import type { PoolClient } from 'pg'
import { withTransaction } from '@/lib/db'
import type { TactCommand } from '@/lib/schemas/tact'
import { findTactOwner, type TactOwner } from '@/lib/server/tact/owner-store'
import { dependencyStatuses, wouldCreateCycle } from '@/lib/server/tact/dependencies'
import { isTaskBlocked, validateTaskTransition, type TactTaskTransitionRejectionCode } from '@/lib/tact/transitions'
import type { TactTaskStatus } from '@/lib/tact/types'

interface Receipt {
  id: string
  revision?: number
}

type Rejection = TactTaskTransitionRejectionCode | 'not_found' | 'forbidden' | 'idempotency_conflict'
  | 'revision_conflict' | 'dependency_cycle' | 'result_required' | 'task_closed' | 'reopen_confirmation_required' | 'dependency_reason_required'

export type TactCommandResult = { ok: true; receipt: Receipt } | { ok: false; code: Rejection }

interface Event {
  project_id: string | null
  plan_id?: string | null
  task_id?: string
  detail?: string | null
  result?: string | null
  from?: TactTaskStatus
  to?: TactTaskStatus
}

type Change = { receipt: Receipt; event?: Event } | { code: Rejection }

interface TaskRow {
  id: string
  project_id: string | null
  plan_id: string | null
  revision: number
  status: TactTaskStatus
  blocked_reason: string | null
  planned_on: string | null
  planned_week: string | null
}

type TaskCommand = Extract<TactCommand, { taskId: string }>

async function updateTask(client: PoolClient, owner: TactOwner, command: TaskCommand): Promise<Change> {
  const scope = [owner.workspaceId, command.taskId]
  const { rows: [task] } = await client.query<TaskRow>(
    `SELECT id, project_id, plan_id, revision, status, blocked_reason,
       to_char(planned_on, 'YYYY-MM-DD') AS planned_on, to_char(planned_week, 'YYYY-MM-DD') AS planned_week
     FROM public.tact_tasks WHERE workspace_id = $1 AND id = $2 FOR UPDATE`, scope,
  )
  if (!task) return { code: 'not_found' }
  if (task.revision !== command.expectedRevision) return { code: 'revision_conflict' }

  const unchanged = { receipt: { id: task.id, revision: task.revision } }
  const receipt = { id: task.id, revision: task.revision + 1 }
  const event: Event = { project_id: task.project_id, plan_id: task.plan_id, task_id: task.id }
  const closed = task.status === 'done' || task.status === 'cancelled'
  if (closed && command.kind !== 'transition') return { code: 'task_closed' }

  switch (command.kind) {
    case 'schedule': {
      const day = command.period.mode === 'day' ? command.period.date : null
      const week = command.period.mode === 'week' ? command.period.date : null
      if (day === task.planned_on && week === task.planned_week) return unchanged
      await client.query(
        'UPDATE public.tact_tasks SET planned_on = $3, planned_week = $4 WHERE workspace_id = $1 AND id = $2',
        [...scope, day, week],
      )
      event.detail = day ? `День · ${day}` : week ? `Неделя с ${week}` : 'Назначение снято'
      break
    }
    case 'block':
      if (task.blocked_reason === command.reason) return unchanged
      await client.query('UPDATE public.tact_tasks SET blocked_reason = $3 WHERE workspace_id = $1 AND id = $2',
        [...scope, command.reason])
      event.detail = command.reason ?? 'Ручная блокировка снята'
      break
    case 'transition': {
      const requiredDependencyStatuses = await dependencyStatuses(client, owner.workspaceId, task.id)
      const validation = validateTaskTransition({
        from: task.status,
        to: command.target,
        channel: 'human',
        ownerAccepted: command.confirmed,
        reason: command.reason,
        manualBlockReason: task.blocked_reason,
        requiredDependencyStatuses,
      })
      if (validation.kind === 'rejected') return { code: validation.code }
      if (validation.kind === 'unchanged') return unchanged
      if (closed && !command.confirmed) {
        const { rowCount } = await client.query(
          `SELECT 1 FROM public.tact_task_dependencies d
           JOIN public.tact_tasks t ON (t.workspace_id, t.id) = (d.workspace_id, d.task_id)
           WHERE d.workspace_id = $1 AND d.requires_task_id = $2 AND t.status = 'done' LIMIT 1`, scope,
        )
        if (rowCount) return { code: 'reopen_confirmation_required' }
      }
      if (command.target === 'review') {
        if (!command.result) return { code: 'result_required' }
        if (isTaskBlocked({ manualBlockReason: task.blocked_reason, requiredDependencyStatuses })) {
          return { code: 'task_blocked' }
        }
      }
      await client.query(
        `UPDATE public.tact_tasks SET status = $3,
           result = CASE WHEN $3 = 'review' THEN $4 WHEN $3 IN ('inbox', 'ready') THEN NULL ELSE result END,
           completed_at = CASE WHEN $3 = 'done' THEN now() END,
           completed_by = CASE WHEN $3 = 'done' THEN $5::uuid END
         WHERE workspace_id = $1 AND id = $2`,
        [...scope, command.target, command.result, owner.userId],
      )
      event.from = task.status
      event.to = command.target
      event.detail = command.reason
      event.result = command.target === 'review' ? command.result : null
      break
    }
    case 'dependency': {
      if (command.operation === 'remove' && !command.reason) return { code: 'dependency_reason_required' }
      const edge = [...scope, command.requiresTaskId]
      const { rows: [other] } = await client.query<{ title: string }>(
        'SELECT title FROM public.tact_tasks WHERE workspace_id = $1 AND id = $2',
        [owner.workspaceId, command.requiresTaskId],
      )
      if (!other) return { code: 'not_found' }
      if (command.operation === 'add' && await wouldCreateCycle(client, owner.workspaceId, task.id, command.requiresTaskId)) {
        return { code: 'dependency_cycle' }
      }
      const changed = await client.query(command.operation === 'add'
        ? `INSERT INTO public.tact_task_dependencies (workspace_id, task_id, requires_task_id)
           VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`
        : `DELETE FROM public.tact_task_dependencies WHERE workspace_id = $1 AND task_id = $2 AND requires_task_id = $3`, edge)
      if (!changed.rowCount) return unchanged
      event.detail = command.operation === 'add' ? `Добавлена: ${other.title}` : `Снята: ${other.title}. Причина: ${command.reason}`
      break
    }
  }

  await client.query(
    'UPDATE public.tact_tasks SET revision = revision + 1, updated_at = now() WHERE workspace_id = $1 AND id = $2', scope,
  )
  return { receipt, event }
}

async function applyChange(client: PoolClient, owner: TactOwner, command: TactCommand): Promise<Change> {
  const workspaceId = owner.workspaceId
  if ('taskId' in command) return updateTask(client, owner, command)
  switch (command.kind) {
    case 'create_project': {
      const { rows: [{ id }] } = await client.query<{ id: string }>(
        'INSERT INTO public.tact_projects (workspace_id, title, objective) VALUES ($1, $2, $3) RETURNING id',
        [workspaceId, command.title, command.objective],
      )
      return { receipt: { id }, event: { project_id: id } }
    }
    case 'create_plan': {
      const { rows: [plan] } = await client.query<{ id: string }>(
        `INSERT INTO public.tact_plans (workspace_id, project_id, title, outcome)
         SELECT workspace_id, id, $3, $4 FROM public.tact_projects WHERE workspace_id = $1 AND id = $2
         RETURNING id`,
        [workspaceId, command.projectId, command.title, command.outcome],
      )
      return plan ? { receipt: plan, event: { project_id: command.projectId, plan_id: plan.id, detail: command.title } }
        : { code: 'not_found' }
    }
    case 'create_task': {
      const { rows: [task] } = await client.query<{ id: string }>(
        `INSERT INTO public.tact_tasks (workspace_id, project_id, plan_id, title, next_action, acceptance, priority, required)
         SELECT $1, $2, $3, $4, $5, $6, $7, $8
         WHERE ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM public.tact_projects WHERE workspace_id = $1 AND id = $2))
           AND ($3::uuid IS NULL OR EXISTS (
             SELECT 1 FROM public.tact_plans WHERE workspace_id = $1 AND project_id = $2 AND id = $3
           ))
         RETURNING id`,
        [workspaceId, command.projectId, command.planId, command.title, command.nextAction,
          command.acceptance, command.priority, command.required],
      )
      if (!task) return { code: 'not_found' }
      return {
        receipt: { ...task, revision: 1 },
        event: { project_id: command.projectId, plan_id: command.planId, task_id: task.id, detail: command.title },
      }
    }
  }
}

export async function executeTactCommand(sessionUserId: string, command: TactCommand): Promise<TactCommandResult> {
  // Zod формирует поля в стабильном порядке и нормализует значения до вычисления хеша.
  const hash = createHash('sha256').update(JSON.stringify(command)).digest('hex')
  return withTransaction(async (client) => {
    const owner = await findTactOwner(sessionUserId, client)
    if (!owner) return { ok: false, code: 'forbidden' }
    const key = [owner.workspaceId, command.requestId]
    const { rows: [previous] } = await client.query<{
      actor_user_id: string; command_type: string; payload_hash: string; receipt: Receipt
    }>('SELECT actor_user_id, command_type, payload_hash, receipt FROM public.tact_commands WHERE workspace_id = $1 AND request_id = $2', key)
    if (previous) {
      return previous.actor_user_id === owner.userId && previous.command_type === command.kind && previous.payload_hash === hash
        ? { ok: true, receipt: previous.receipt }
        : { ok: false, code: 'idempotency_conflict' }
    }

    const change = await applyChange(client, owner, command)
    if ('code' in change) return { ok: false, code: change.code }

    await client.query(
      `INSERT INTO public.tact_commands (workspace_id, request_id, actor_user_id, command_type, payload_hash, receipt)
       VALUES ($1, $2, $3, $4, $5, $6)`, [...key, owner.userId, command.kind, hash, change.receipt],
    )
    if (change.event) {
      const { project_id, plan_id, task_id, detail, result, from, to } = change.event
      await client.query(
        `INSERT INTO public.tact_events (workspace_id, request_id, event_type, project_id, plan_id, task_id,
          revision, detail, result, from_status, to_status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [...key, command.kind, project_id, plan_id, task_id, change.receipt.revision, detail, result, from, to],
      )
    }
    return { ok: true, receipt: change.receipt }
  })
}
