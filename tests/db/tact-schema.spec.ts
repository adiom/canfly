import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { withTransaction } from '@/lib/db'
import type { PoolClient } from 'pg'

const rollback = new Error('Откат тестовых данных')

async function rejectsDdlConstraint(client: PoolClient, sql: string, values: unknown[], code: string) {
  await client.query('SAVEPOINT tact_check')
  try {
    await expect(client.query(sql, values)).rejects.toMatchObject({ code })
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT tact_check')
    await client.query('RELEASE SAVEPOINT tact_check')
  }
}

test('схема запрещает чужие связи, несогласованный статус и потерю журнала', async () => {
  await expect(withTransaction(async (client) => {
    const owner = randomUUID()
    const otherOwner = randomUUID()
    const space = randomUUID()
    const otherSpace = randomUUID()
    const project = randomUUID()
    const secondProject = randomUUID()
    const plan = randomUUID()
    const task = randomUUID()
    const otherTask = randomUUID()
    const request = randomUUID()
    await client.query("INSERT INTO users (id, handle, display_name) VALUES ($1, $1::uuid::text, 'Владелец'), ($2, $2::uuid::text, 'Другой')", [owner, otherOwner])
    await client.query("INSERT INTO tact_workspaces (id, owner_user_id, title) VALUES ($1, $2, 'Свои'), ($3, $4, 'Чужие')",
      [space, owner, otherSpace, otherOwner])
    await client.query("INSERT INTO tact_projects (id, workspace_id, title) VALUES ($1, $2, 'Проект'), ($3, $2, 'Ещё проект')",
      [project, space, secondProject])
    await client.query("INSERT INTO tact_plans (id, workspace_id, project_id, title) VALUES ($1, $2, $3, 'План')",
      [plan, space, project])
    await client.query("INSERT INTO tact_tasks (id, workspace_id, title) VALUES ($1, $2, 'Задача'), ($3, $4, 'Другая задача')",
      [task, space, otherTask, otherSpace])

    await rejectsDdlConstraint(client, "INSERT INTO tact_tasks (workspace_id, project_id, title) VALUES ($1, $2, 'Задача')",
      [otherSpace, project], '23503')
    await rejectsDdlConstraint(client, "INSERT INTO tact_tasks (workspace_id, project_id, plan_id, title) VALUES ($1, $2, $3, 'Задача')",
      [space, secondProject, plan], '23503')
    await rejectsDdlConstraint(client, 'INSERT INTO tact_task_dependencies (workspace_id, task_id, requires_task_id) VALUES ($1, $2, $3)',
      [space, task, otherTask], '23503')
    await rejectsDdlConstraint(client, "UPDATE tact_tasks SET status = 'done' WHERE id = $1", [task], '23514')
    await rejectsDdlConstraint(client, "UPDATE tact_tasks SET status = 'blocked' WHERE id = $1", [task], '23514')
    await rejectsDdlConstraint(client, "UPDATE tact_tasks SET planned_week = '2026-12-22' WHERE id = $1", [task], '23514')
    const insertReceipt = `INSERT INTO tact_commands (workspace_id, request_id, actor_user_id, command_type, payload_hash, receipt)
      VALUES ($1, $2, $3, 'create_task', repeat('0',64), '{}')`
    await client.query(insertReceipt, [space, request, owner])
    await rejectsDdlConstraint(client, insertReceipt, [space, request, owner], '23505')
    await rejectsDdlConstraint(client, insertReceipt, [otherSpace, request, owner], '23503')
    await client.query("INSERT INTO tact_events (workspace_id, request_id, task_id, event_type) VALUES ($1, $2, $3, 'create_task')",
      [space, request, task])
    await rejectsDdlConstraint(client, 'DELETE FROM tact_tasks WHERE id = $1', [task], '23503')
    await rejectsDdlConstraint(client, 'DELETE FROM users WHERE id = $1', [owner], '23503')
    throw rollback
  })).rejects.toBe(rollback)
})
