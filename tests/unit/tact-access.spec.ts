import { expect, test } from '@playwright/test'
import { tactCommandSchema } from '@/lib/schemas/tact'
import { configuredTactOwner } from '@/lib/tact/access'

const owner = '635451de-3887-448e-88fc-1effe31c75af'
const other = '349468f5-e7b4-40d3-8f25-370c65f03d67'

test('пустая или некорректная настройка, гость и другой пользователь не дают доступ', () => {
  for (const [configuration, user] of [[undefined, owner], ['', owner], ['admin', owner], [owner, null], [owner, other]]) {
    expect(configuredTactOwner(configuration, user)).toBeNull()
  }
  expect(configuredTactOwner(owner.toUpperCase(), owner)).toBe(owner)
})

test('команда нормализуется, входные идентификаторы владельца и пространства отбрасываются', () => {
  expect(tactCommandSchema.parse({
    kind: 'create_project', requestId: owner.toUpperCase(), title: ' Проект ', objective: ' ',
    workspaceId: other, ownerUserId: other,
  })).toEqual({ kind: 'create_project', requestId: owner, title: 'Проект', objective: null })
})

test('назначение недели требует понедельника, дата и исходная ревизия обязательны', () => {
  const request = { kind: 'schedule', requestId: owner, taskId: other, expectedRevision: '1' }
  for (const date of ['2026-12-22', '2026-02-29', '0000-01-03']) {
    expect(tactCommandSchema.safeParse({ ...request, period: { mode: 'week', date } }).success).toBe(false)
  }
  expect(tactCommandSchema.safeParse({ ...request, period: { mode: 'week', date: '2026-12-21' } }).success).toBe(true)
  expect(tactCommandSchema.safeParse({ ...request, expectedRevision: '0', period: { mode: 'none' } }).success).toBe(false)
})

test('отсутствие приоритета и пустая причина зависимости нормализуются в null', () => {
  const base = { kind: 'create_task', requestId: owner, projectId: '', planId: '', title: 'Задача', nextAction: '', acceptance: '', required: 'yes' } as const
  expect(tactCommandSchema.parse({ ...base, priority: '' })).toMatchObject({ priority: null })
  expect(tactCommandSchema.parse({ ...base, priority: null })).toMatchObject({ priority: null })
  expect(tactCommandSchema.parse({ ...base, priority: 'high' })).toMatchObject({ priority: 'high' })

  const dependency = { kind: 'dependency', requestId: owner, taskId: other, expectedRevision: '1', operation: 'add', requiresTaskId: owner }
  expect(tactCommandSchema.parse({ ...dependency, reason: '   ' })).toMatchObject({ reason: null })
})
