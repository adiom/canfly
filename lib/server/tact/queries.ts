import 'server-only'

import { dbQuery, dbQueryOne } from '@/lib/db'
import { requireTactOwner } from '@/lib/server/tact/auth'
import { tactId } from '@/lib/schemas/tact'
import type { TactTaskPriority, TactTaskStatus } from '@/lib/tact/types'

interface Project {
  id: string
  title: string
  objective: string | null
}

interface Plan {
  id: string
  title: string
  outcome: string | null
}

export interface TactTask {
  id: string
  title: string
  project_id: string | null
  project_title: string | null
  plan_id: string | null
  plan_title: string | null
  revision: number
  status: TactTaskStatus
  priority: TactTaskPriority
  required: boolean
  next_action: string | null
  acceptance: string | null
  blocked_reason: string | null
  blocked: boolean
  dependency_statuses: TactTaskStatus[]
  result: string | null
  planned_on: string | null
  planned_week: string | null
}

export interface TactEvent {
  id: string
  event_type: string
  detail: string | null
  result: string | null
  from_status: TactTaskStatus | null
  to_status: TactTaskStatus | null
  occurred_at: string
}

const tasks = `
  SELECT t.id, t.title, t.project_id, p.title AS project_title, t.plan_id, pl.title AS plan_title,
    t.revision, t.status, t.priority, t.required, t.next_action, t.acceptance, t.blocked_reason, t.result,
    to_char(t.planned_on, 'YYYY-MM-DD') AS planned_on, to_char(t.planned_week, 'YYYY-MM-DD') AS planned_week,
    t.blocked_reason IS NOT NULL OR dep.blocked AS blocked, dep.statuses AS dependency_statuses
  FROM public.tact_tasks t
  LEFT JOIN public.tact_projects p ON (p.workspace_id, p.id) = (t.workspace_id, t.project_id)
  LEFT JOIN public.tact_plans pl ON (pl.workspace_id, pl.project_id, pl.id) = (t.workspace_id, t.project_id, t.plan_id)
  CROSS JOIN LATERAL (
    SELECT coalesce(bool_or(required.status <> 'done'), false) AS blocked,
      coalesce(array_agg(required.status), ARRAY[]::text[]) AS statuses
    FROM public.tact_task_dependencies d
    JOIN public.tact_tasks required ON (required.workspace_id, required.id) = (d.workspace_id, d.requires_task_id)
    WHERE d.workspace_id = t.workspace_id AND d.task_id = t.id
  ) dep
  WHERE t.workspace_id = $1
`
const taskOrder = ` ORDER BY CASE t.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 WHEN 'low' THEN 2 ELSE 3 END,
  t.updated_at DESC, t.id`

const events = `
  SELECT id, event_type, detail, result, from_status, to_status,
    to_char(created_at AT TIME ZONE $3, 'DD.MM.YYYY HH24:MI') AS occurred_at
  FROM public.tact_events
  WHERE workspace_id = $1
`

export async function listTactProjects() {
  const owner = await requireTactOwner()
  return dbQuery<Project & { task_count: number; blocked_count: number }>(
    `SELECT p.id, p.title, p.objective,
      count(t.id)::integer AS task_count,
      count(t.id) FILTER (WHERE t.status NOT IN ('done', 'cancelled') AND
        (t.blocked_reason IS NOT NULL OR EXISTS (
          SELECT 1 FROM public.tact_task_dependencies d JOIN public.tact_tasks r
            ON (r.workspace_id, r.id) = (d.workspace_id, d.requires_task_id)
          WHERE d.workspace_id = t.workspace_id AND d.task_id = t.id AND r.status <> 'done'
        )))::integer AS blocked_count
     FROM public.tact_projects p
     LEFT JOIN public.tact_tasks t ON (t.workspace_id, t.project_id) = (p.workspace_id, p.id)
     WHERE p.workspace_id = $1 GROUP BY p.id ORDER BY p.created_at DESC, p.id`,
    [owner.workspaceId],
  )
}

export async function getTactProject(id: string) {
  const owner = await requireTactOwner()
  if (!tactId.safeParse(id).success) return null
  const scope = [owner.workspaceId, id]
  const project = await dbQueryOne<Project>(
    'SELECT id, title, objective FROM public.tact_projects WHERE workspace_id = $1 AND id = $2', scope,
  )
  if (!project) return null

  const plans = await dbQuery<Plan>(
    'SELECT id, title, outcome FROM public.tact_plans WHERE workspace_id = $1 AND project_id = $2 ORDER BY created_at, id', scope,
  )
  const projectTasks = await dbQuery<TactTask>(`${tasks} AND t.project_id = $2 ${taskOrder}`, scope)
  const history = await dbQuery<TactEvent>(
    `${events} AND project_id = $2 ORDER BY id DESC LIMIT 50`, [...scope, owner.timezone],
  )
  return { ...project, plans, tasks: projectTasks, history }
}

export async function listTactTasks(filter: 'all' | 'open' | 'closed') {
  const owner = await requireTactOwner()
  return dbQuery<TactTask>(
    `${tasks} AND ($2 = 'all' OR (t.status IN ('done', 'cancelled')) = ($2 = 'closed')) ${taskOrder}`,
    [owner.workspaceId, filter],
  )
}

export async function getTactAgenda(period: 'day' | 'week') {
  const owner = await requireTactOwner()
  const date = await dbQueryOne<{ today: string; monday: string }>(
    `SELECT to_char(now() AT TIME ZONE $1, 'YYYY-MM-DD') AS today,
      to_char(date_trunc('week', now() AT TIME ZONE $1), 'YYYY-MM-DD') AS monday`,
    [owner.timezone],
  )
  if (!date) throw new Error('Canfly Tact: календарь недоступен')

  const agenda = await dbQuery<TactTask>(
    `${tasks} AND t.status NOT IN ('done', 'cancelled')
      AND (t.status = 'review' OR t.blocked_reason IS NOT NULL OR dep.blocked
        OR ($4 = 'day' AND t.planned_on = $2::date)
        OR ($4 = 'week' AND (
          (t.planned_on >= $3::date AND t.planned_on < $3::date + 7) OR t.planned_week = $3::date
        ))) ${taskOrder}`,
    [owner.workspaceId, date.today, date.monday, period],
  )
  return { ...date, agenda }
}

interface RelatedTask {
  id: string
  title: string
  status: TactTaskStatus
}

export async function getTactTask(id: string) {
  const owner = await requireTactOwner()
  if (!tactId.safeParse(id).success) return null
  const scope = [owner.workspaceId, id]
  const task = await dbQueryOne<TactTask>(`${tasks} AND t.id = $2`, scope)
  if (!task) return null

  const related = await dbQuery<RelatedTask & { relation: 'requires' | 'dependent' }>(
    `SELECT t.id, t.title, t.status, CASE WHEN d.task_id = $2 THEN 'requires' ELSE 'dependent' END AS relation
     FROM public.tact_task_dependencies d
     JOIN public.tact_tasks t ON t.workspace_id = d.workspace_id
       AND t.id = CASE WHEN d.task_id = $2 THEN d.requires_task_id ELSE d.task_id END
     WHERE d.workspace_id = $1 AND (d.task_id = $2 OR d.requires_task_id = $2)
     ORDER BY t.title, t.id`, scope,
  )
  const history = await dbQuery<TactEvent>(
    `${events} AND task_id = $2 ORDER BY id DESC LIMIT 50`, [...scope, owner.timezone],
  )
  return { task, related, history }
}

export async function listTactDependencyOptions(taskId: string) {
  const owner = await requireTactOwner()
  if (!tactId.safeParse(taskId).success) return []
  return dbQuery<RelatedTask>(
    `SELECT t.id, t.title, t.status FROM public.tact_tasks t
     WHERE t.workspace_id = $1 AND t.id <> $2
       AND EXISTS (SELECT 1 FROM public.tact_tasks WHERE workspace_id = $1 AND id = $2)
       AND NOT EXISTS (
       SELECT 1 FROM public.tact_task_dependencies d
       WHERE d.workspace_id = t.workspace_id AND d.task_id = $2 AND d.requires_task_id = t.id
     )
     ORDER BY t.title, t.id`, [owner.workspaceId, taskId],
  )
}
