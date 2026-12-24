import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { dbQuery, dbQueryOne } from '@/lib/db'
import { tactCommandSchema } from '@/lib/schemas/tact'
import { executeTactCommand } from '@/lib/server/tact/commands'
import { findTactOwner } from '@/lib/server/tact/owner-store'

const owner = randomUUID()
const other = randomUUID()
const space = randomUUID()
const otherSpace = randomUUID()
const outside = randomUUID()
let initialOwner: string | undefined

test.beforeAll(async () => {
  initialOwner = process.env.CANFLY_TACT_OWNER_ID
  process.env.CANFLY_TACT_OWNER_ID = owner
  await dbQuery(`INSERT INTO users (id, handle, display_name, is_admin)
    VALUES ($1, $1::uuid::text, 'Владелец', true), ($2, $2::uuid::text, 'Другой администратор', true)`, [owner, other])
  await dbQuery(`INSERT INTO tact_workspaces (id, owner_user_id, title, enabled)
    VALUES ($1, $2, 'Планировщик', true), ($3, $4, 'Чужое пространство', true)`, [space, owner, otherSpace, other])
  await dbQuery("INSERT INTO tact_tasks (id, workspace_id, title) VALUES ($1, $2, 'Чужая задача')", [outside, otherSpace])
})

test.afterAll(async () => {
  try {
    await dbQuery('DELETE FROM tact_events WHERE workspace_id IN ($1, $2)', [space, otherSpace])
    await dbQuery('DELETE FROM tact_commands WHERE workspace_id IN ($1, $2)', [space, otherSpace])
    await dbQuery('DELETE FROM tact_task_dependencies WHERE workspace_id IN ($1, $2)', [space, otherSpace])
    await dbQuery('DELETE FROM tact_tasks WHERE workspace_id IN ($1, $2)', [space, otherSpace])
    await dbQuery('DELETE FROM tact_plans WHERE workspace_id IN ($1, $2)', [space, otherSpace])
    await dbQuery('DELETE FROM tact_projects WHERE workspace_id IN ($1, $2)', [space, otherSpace])
    await dbQuery('DELETE FROM tact_workspaces WHERE id IN ($1, $2)', [space, otherSpace])
    await dbQuery('DELETE FROM users WHERE id IN ($1, $2)', [owner, other])
  } finally {
    if (initialOwner === undefined) delete process.env.CANFLY_TACT_OWNER_ID
    else process.env.CANFLY_TACT_OWNER_ID = initialOwner
  }
})

function command(input: Record<string, unknown>, actor = owner) {
  return executeTactCommand(actor, tactCommandSchema.parse({ requestId: randomUUID(), ...input }))
}

async function makeTask(title: string) {
  const result = await command({
    kind: 'create_task', title, projectId: '', planId: '', nextAction: 'Первый шаг', acceptance: '',
    priority: 'medium', required: 'yes',
  })
  if (!result.ok) throw new Error(result.code)
  return result.receipt.id
}

test('актуальные признаки администратора, живого пользователя и пространства обязательны', async () => {
  expect(await findTactOwner(owner)).toMatchObject({ workspaceId: space, userId: owner })
  expect(await findTactOwner(other)).toBeNull()
  expect(await findTactOwner(null)).toBeNull()
  try {
    await dbQuery('UPDATE users SET is_admin = false WHERE id = $1', [owner])
    expect(await findTactOwner(owner)).toBeNull()
    await dbQuery('UPDATE users SET is_admin = true, is_deleted = true WHERE id = $1', [owner])
    expect(await findTactOwner(owner)).toBeNull()
    await dbQuery('UPDATE users SET is_deleted = false WHERE id = $1', [owner])
    await dbQuery('UPDATE tact_workspaces SET enabled = false WHERE id = $1', [space])
    expect(await findTactOwner(owner)).toBeNull()
    expect(await command({ kind: 'create_project', title: 'Закрыто', objective: '' })).toEqual({ ok: false, code: 'forbidden' })
  } finally {
    await dbQuery('UPDATE users SET is_admin = true, is_deleted = false WHERE id = $1', [owner])
    await dbQuery('UPDATE tact_workspaces SET enabled = true WHERE id = $1', [space])
  }
})

test('создание проекта, плана и задачи связывает только объекты нужного проекта', async () => {
  const project = await command({ kind: 'create_project', title: 'Связи', objective: 'Цель' })
  const otherProject = await command({ kind: 'create_project', title: 'Другой проект', objective: '' })
  if (!project.ok || !otherProject.ok) throw new Error('Не удалось создать проект')
  const projectId = project.receipt.id
  const plan = await command({ kind: 'create_plan', projectId, title: 'План', outcome: 'Результат' })
  if (!plan.ok) throw new Error(plan.code)
  const input = {
    kind: 'create_task', projectId, planId: plan.receipt.id, title: 'Задача плана',
    nextAction: '', acceptance: '', priority: 'high', required: 'no',
  }
  expect(await command({ ...input, projectId: otherProject.receipt.id })).toEqual({ ok: false, code: 'not_found' })
  const created = await command(input)
  if (!created.ok) throw new Error(created.code)
  expect(await dbQueryOne('SELECT project_id, plan_id, required FROM tact_tasks WHERE workspace_id = $1 AND id = $2',
    [space, created.receipt.id])).toEqual({ project_id: projectId, plan_id: plan.receipt.id, required: false })
  expect(await dbQuery("SELECT event_type FROM tact_events WHERE project_id = $1 ORDER BY id", [projectId]))
    .toEqual(['create_project', 'create_plan', 'create_task'].map((event_type) => ({ event_type })))
})

test('повтор возвращает квитанцию, конкурирующая ревизия отклоняется, чужой ID скрыт', async () => {
  const taskId = await makeTask('Квитанции')
  const schedule = { kind: 'schedule', taskId, expectedRevision: '1', period: { mode: 'day', date: '2026-12-24' } }
  const requestId = randomUUID()
  const [first, retry] = await Promise.all([command({ ...schedule, requestId }), command({ ...schedule, requestId })])
  expect(first).toEqual({ ok: true, receipt: { id: taskId, revision: 2 } })
  expect(retry).toEqual(first)
  expect(await command({ ...schedule, requestId, period: { mode: 'none' } })).toEqual({ ok: false, code: 'idempotency_conflict' })
  expect(await command(schedule)).toEqual({ ok: false, code: 'revision_conflict' })
  expect(await command({ ...schedule, taskId: outside })).toEqual({ ok: false, code: 'not_found' })
  expect(await command({ ...schedule, expectedRevision: '2' })).toEqual(first)

  const [left, right] = await Promise.all([
    command({ kind: 'block', taskId, expectedRevision: '2', reason: 'Левая' }),
    command({ kind: 'block', taskId, expectedRevision: '2', reason: 'Правая' }),
  ])
  expect([left, right]).toContainEqual({ ok: true, receipt: { id: taskId, revision: 3 } })
  expect([left, right]).toContainEqual({ ok: false, code: 'revision_conflict' })
  expect(await dbQueryOne('SELECT count(*)::int AS n FROM tact_events WHERE workspace_id = $1 AND task_id = $2', [space, taskId]))
    .toEqual({ n: 3 })
  expect(await dbQueryOne(`SELECT to_char(planned_on, 'YYYY-MM-DD') AS day, next_action, revision
    FROM tact_tasks WHERE id = $1`, [taskId])).toEqual({ day: '2026-12-24', next_action: 'Первый шаг', revision: 3 })
})

test('конкурентные рёбра не создают цикл, для приёмки нужны результат и решение владельца', async () => {
  const a = await makeTask('Первый узел')
  const b = await makeTask('Второй узел')
  const dependency = { kind: 'dependency', expectedRevision: '1', operation: 'add' }
  const [ab, ba] = await Promise.all([
    command({ ...dependency, taskId: a, requiresTaskId: b }),
    command({ ...dependency, taskId: b, requiresTaskId: a }),
  ])
  expect([ab, ba].filter((result) => result.ok)).toHaveLength(1)
  expect([ab, ba]).toContainEqual({ ok: false, code: 'dependency_cycle' })
  expect(await command({ ...dependency, taskId: ab.ok ? a : b, requiresTaskId: outside, expectedRevision: '2' }))
    .toEqual({ ok: false, code: 'not_found' })

  const taskId = ab.ok ? a : b
  const requiresTaskId = ab.ok ? b : a
  const transition = { kind: 'transition', taskId, result: '', reason: '' }
  expect((await command({ ...transition, target: 'ready', expectedRevision: '2' })).ok).toBe(true)
  expect(await command({ ...transition, target: 'in_progress', expectedRevision: '3' })).toEqual({ ok: false, code: 'task_blocked' })
  expect((await command({ ...dependency, operation: 'remove', reason: 'Больше не нужна', taskId, requiresTaskId, expectedRevision: '3' })).ok).toBe(true)
  expect((await command({ ...transition, target: 'in_progress', expectedRevision: '4' })).ok).toBe(true)
  expect(await command({ ...transition, target: 'review', expectedRevision: '5' })).toEqual({ ok: false, code: 'result_required' })
  expect((await command({ ...transition, target: 'review', expectedRevision: '5', result: 'Проверяемый результат' })).ok).toBe(true)
  expect(await command({ ...transition, target: 'done', expectedRevision: '6', reason: 'Проверено' }))
    .toEqual({ ok: false, code: 'owner_acceptance_required' })
  expect((await command({ ...transition, target: 'done', expectedRevision: '6', reason: 'Проверено', confirmed: 'yes' })).ok)
    .toBe(true)
  expect((await command({ ...transition, target: 'ready', expectedRevision: '7', reason: 'Нужны правки' })).ok).toBe(true)

  expect(await dbQueryOne('SELECT status, result, completed_by FROM tact_tasks WHERE id = $1', [taskId]))
    .toEqual({ status: 'ready', result: null, completed_by: null })
  expect(await dbQuery('SELECT detail, result FROM tact_events WHERE task_id = $1 AND to_status IN ($2, $3) ORDER BY id',
    [taskId, 'review', 'done'])).toEqual([
    { detail: null, result: 'Проверяемый результат' }, { detail: 'Проверено', result: null },
  ])
})

test('ошибка INSERT в журнал откатывает задачу и квитанцию', async () => {
  const privileges = await dbQueryOne<{ allowed: boolean }>(
    "SELECT has_table_privilege('public.tact_events', 'TRIGGER') AND has_schema_privilege('public', 'CREATE') AS allowed",
  )
  test.skip(!privileges?.allowed, 'Для управляемого сбоя нужен локальный владелец схемы')
  const taskId = await makeTask('Откат журнала')
  const requestId = randomUUID()
  await dbQuery(`CREATE FUNCTION public.tact_test_event_failure() RETURNS trigger LANGUAGE plpgsql
    AS $body$ BEGIN RAISE EXCEPTION 'Проверка отката'; END; $body$`)
  try {
    await dbQuery(`CREATE TRIGGER tact_test_event_failure BEFORE INSERT ON public.tact_events FOR EACH ROW
      EXECUTE FUNCTION public.tact_test_event_failure()`)
    await expect(command({ requestId, kind: 'block', taskId, reason: 'Не сохранится', expectedRevision: '1' }))
      .rejects.toMatchObject({ code: 'P0001' })
    expect(await dbQueryOne('SELECT revision, blocked_reason FROM tact_tasks WHERE id = $1', [taskId]))
      .toEqual({ revision: 1, blocked_reason: null })
    expect(await dbQueryOne('SELECT receipt FROM tact_commands WHERE workspace_id = $1 AND request_id = $2', [space, requestId]))
      .toBeNull()
  } finally {
    await dbQuery('DROP TRIGGER IF EXISTS tact_test_event_failure ON public.tact_events')
    await dbQuery('DROP FUNCTION public.tact_test_event_failure()')
  }
})
