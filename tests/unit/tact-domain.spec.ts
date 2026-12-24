import { test, expect } from '@playwright/test'
import { summarizePlanProgress } from '@/lib/tact/progress'
import { isTaskBlocked, validateTaskTransition } from '@/lib/tact/transitions'
import type { TactTaskStatus } from '@/lib/tact/types'

const allowedTargets: Record<TactTaskStatus, readonly TactTaskStatus[]> = {
  inbox: ['ready', 'cancelled'],
  ready: ['inbox', 'in_progress', 'cancelled'],
  in_progress: ['ready', 'review', 'cancelled'],
  review: ['in_progress', 'done', 'cancelled'],
  done: ['ready'],
  cancelled: ['ready'],
}

const acceptance = {
  from: 'review',
  to: 'done',
  channel: 'human',
  ownerAccepted: true,
  reason: 'Результат проверен',
} as const

test.describe('переходы задач Tact', () => {
  const statuses = Object.keys(allowedTargets) as TactTaskStatus[]

  for (const from of statuses) {
    for (const to of statuses) {
      test(`${from} → ${to}`, () => {
        const result = validateTaskTransition(from === to ? { from, to, channel: 'human' } : { ...acceptance, from, to })
        if (from === to) {
          expect(result).toEqual({ kind: 'unchanged' })
        } else if (allowedTargets[from].includes(to)) {
          expect(result).toEqual({ kind: 'allowed' })
        } else {
          expect(result).toEqual({ kind: 'rejected', code: 'invalid_transition' })
        }
      })
    }
  }

  test('завершение требует явной владельческой приёмки', () => {
    expect(validateTaskTransition({ ...acceptance, ownerAccepted: false }))
      .toEqual({ kind: 'rejected', code: 'owner_acceptance_required' })
  })

  test('основание приёмки обязательно и не может состоять только из пробелов', () => {
    for (const reason of [undefined, '  \t']) {
      expect(validateTaskTransition({ ...acceptance, reason }))
        .toEqual({ kind: 'rejected', code: 'acceptance_reason_required' })
    }
  })

  test('канал агента не принимает результат даже с основанием и флагом приёмки', () => {
    const agentResult = { ...acceptance, channel: 'agent', reason: 'Результат подготовлен' } as const
    for (const ownerAccepted of [false, true]) {
      expect(validateTaskTransition({ ...agentResult, ownerAccepted }))
        .toEqual({ kind: 'rejected', code: 'agent_cannot_accept' })
    }
  })

  test('отмена требует непустой причины', () => {
    for (const reason of [undefined, '   ']) {
      expect(validateTaskTransition({ from: 'ready', to: 'cancelled', channel: 'human', reason }))
        .toEqual({ kind: 'rejected', code: 'cancellation_reason_required' })
    }
  })

  test('повторное открытие требует непустой причины', () => {
    for (const from of ['done', 'cancelled'] as const) {
      for (const reason of [undefined, '   ']) {
        expect(validateTaskTransition({ from, to: 'ready', channel: 'human', reason }))
          .toEqual({ kind: 'rejected', code: 'reopen_reason_required' })
      }
    }
  })

  test('заблокированную задачу нельзя начать или вернуть к исполнению', () => {
    for (const from of ['ready', 'review'] as const) {
      expect(validateTaskTransition({ from, to: 'in_progress', channel: 'human', manualBlockReason: 'Нужно уточнение' }))
        .toEqual({ kind: 'rejected', code: 'task_blocked' })
    }
  })

  test('заблокированную задачу нельзя принять', () => {
    expect(validateTaskTransition({ ...acceptance, requiredDependencyStatuses: ['cancelled'] }))
      .toEqual({ kind: 'rejected', code: 'task_blocked' })
  })
})

test.describe('блокировка задач Tact', () => {
  test('отсутствие причины и зависимостей не блокирует задачу', () => {
    expect(isTaskBlocked({})).toBe(false)
    expect(isTaskBlocked({ manualBlockReason: '   ', requiredDependencyStatuses: [] })).toBe(false)
  })

  test('ручная причина блокирует даже при выполненных зависимостях', () => {
    expect(isTaskBlocked({ manualBlockReason: 'Ждём уточнения', requiredDependencyStatuses: ['done'] })).toBe(true)
  })

  test('незавершённая или отменённая зависимость блокирует задачу', () => {
    expect(isTaskBlocked({ requiredDependencyStatuses: ['done', 'in_progress'] })).toBe(true)
    expect(isTaskBlocked({ requiredDependencyStatuses: ['cancelled'] })).toBe(true)
  })

  test('все обязательные зависимости выполнены', () => {
    expect(isTaskBlocked({ manualBlockReason: null, requiredDependencyStatuses: ['done', 'done'] })).toBe(false)
  })
})

test.describe('прогресс плана Tact', () => {
  test('пустой план не подтверждает завершение', () => {
    expect(summarizePlanProgress([])).toEqual({
      requiredTotal: 0, requiredDone: 0, inReview: 0, blocked: 0, cancelled: 0, allRequiredAccepted: false,
    })
  })

  test('план без обязательных задач не подтверждает завершение', () => {
    expect(summarizePlanProgress([{ status: 'done', required: false }])).toMatchObject({
      requiredTotal: 0, requiredDone: 0, allRequiredAccepted: false,
    })
  })

  test('смешанный план считает отмену и блокировку отдельно, не меняя входные данные', () => {
    const tasks = Object.freeze([
      Object.freeze({ status: 'done', required: true } as const),
      Object.freeze({ status: 'done', required: false } as const),
      Object.freeze({ status: 'cancelled', required: true } as const),
      Object.freeze({ status: 'review', required: false, manualBlockReason: 'Ждём уточнения' } as const),
      Object.freeze({ status: 'in_progress', required: true, requiredDependencyStatuses: Object.freeze(['ready'] as const) } as const),
      Object.freeze({ status: 'cancelled', required: false } as const),
    ])
    expect(summarizePlanProgress(tasks)).toEqual({
      requiredTotal: 3, requiredDone: 1, inReview: 1, blocked: 2, cancelled: 2, allRequiredAccepted: false,
    })
  })

  test('все обязательные задачи приняты, необязательная отмена этому не мешает', () => {
    expect(summarizePlanProgress([{ status: 'done', required: true }, { status: 'cancelled', required: false }]))
      .toMatchObject({ requiredTotal: 1, requiredDone: 1, allRequiredAccepted: true })
  })
})
