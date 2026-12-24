import { z } from 'zod'
import type { TactPriority, TactTaskPriority, TactTaskStatus } from '@/lib/tact/types'

export const tactId = z.string().uuid().transform((value) => value.toLowerCase())
const title = z.string().trim().min(1).max(160)
const detail = z.string().trim().max(4000).transform((value) => value || null)
const optionalId = z.union([tactId, z.literal('')]).transform((value) => value || null)
const date = z.string().date().refine((value) => !value.startsWith('0000-'))
const week = date.refine((value) => new Date(value).getUTCDay() === 1)
export const tactStatuses = ['inbox', 'ready', 'in_progress', 'review', 'done', 'cancelled'] as const satisfies readonly TactTaskStatus[]
export const tactPriorities = ['high', 'medium', 'low'] as const satisfies readonly TactPriority[]

const request = z.object({ requestId: tactId })
const task = request.extend({
  taskId: tactId,
  expectedRevision: z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(z.number().max(2147483647)),
})

export const tactCommandSchema = z.discriminatedUnion('kind', [
  request.extend({ kind: z.literal('create_project'), title, objective: detail }),
  request.extend({ kind: z.literal('create_plan'), projectId: tactId, title, outcome: detail }),
  request.extend({
    kind: z.literal('create_task'),
    projectId: optionalId,
    planId: optionalId,
    title,
    nextAction: detail,
    acceptance: detail,
    priority: z.union([z.enum(tactPriorities), z.literal(''), z.null()]).transform((value): TactTaskPriority => value || null),
    required: z.enum(['yes', 'no']).transform((value) => value === 'yes'),
  }),
  task.extend({
    kind: z.literal('schedule'),
    period: z.union([
      z.object({ mode: z.literal('day'), date }),
      z.object({ mode: z.literal('week'), date: week }),
      z.object({ mode: z.literal('none') }),
    ]),
  }),
  task.extend({ kind: z.literal('block'), reason: detail }),
  task.extend({
    kind: z.literal('transition'),
    target: z.enum(tactStatuses),
    reason: detail,
    result: detail,
    confirmed: z.literal('yes').optional().transform((value) => value === 'yes'),
  }),
  task.extend({
    kind: z.literal('dependency'),
    requiresTaskId: tactId,
    operation: z.enum(['add', 'remove']),
    reason: z.string().trim().max(3800).transform((value) => value || null).optional(),
  }),
]).superRefine((command, context) => {
  if (command.kind === 'create_task' && command.planId && !command.projectId) {
    context.addIssue({ code: 'custom', path: ['planId'], message: 'Выберите проект для плана' })
  }
})

export type TactCommand = z.output<typeof tactCommandSchema>
