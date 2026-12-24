import { isTaskBlocked } from '@/lib/tact/transitions'
import type { TactTaskBlockingInput, TactTaskStatus } from '@/lib/tact/types'

export interface TactPlanProgressTask extends TactTaskBlockingInput {
  readonly status: TactTaskStatus
  readonly required: boolean
}

export interface TactPlanProgress {
  requiredTotal: number
  requiredDone: number
  inReview: number
  blocked: number
  cancelled: number
  allRequiredAccepted: boolean
}

export function summarizePlanProgress(tasks: readonly TactPlanProgressTask[]): TactPlanProgress {
  let requiredTotal = 0
  let requiredDone = 0
  let inReview = 0
  let blocked = 0
  let cancelled = 0

  for (const task of tasks) {
    if (task.required) {
      requiredTotal += 1
      if (task.status === 'done') requiredDone += 1
    }
    if (task.status === 'review') inReview += 1
    if (isTaskBlocked(task)) blocked += 1
    if (task.status === 'cancelled') cancelled += 1
  }

  return {
    requiredTotal,
    requiredDone,
    inReview,
    blocked,
    cancelled,
    allRequiredAccepted: requiredTotal > 0 && requiredDone === requiredTotal,
  }
}
