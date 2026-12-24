import type { TactTaskBlockingInput, TactTaskStatus } from '@/lib/tact/types'

const allowedTargets: Record<TactTaskStatus, readonly TactTaskStatus[]> = {
  inbox: ['ready', 'cancelled'],
  ready: ['inbox', 'in_progress', 'cancelled'],
  in_progress: ['ready', 'review', 'cancelled'],
  review: ['in_progress', 'done', 'cancelled'],
  done: ['ready'],
  cancelled: ['ready'],
}

export interface TactTaskTransitionInput extends TactTaskBlockingInput {
  readonly from: TactTaskStatus
  readonly to: TactTaskStatus
  readonly channel: 'human' | 'agent'
  readonly ownerAccepted?: boolean
  readonly reason?: string | null
}

export type TactTaskTransitionRejectionCode =
  | 'invalid_transition'
  | 'task_blocked'
  | 'agent_cannot_accept'
  | 'owner_acceptance_required'
  | 'acceptance_reason_required'
  | 'cancellation_reason_required'
  | 'reopen_reason_required'

export type TactTaskTransitionResult =
  | { kind: 'allowed' }
  | { kind: 'unchanged' }
  | { kind: 'rejected'; code: TactTaskTransitionRejectionCode }

export function isTaskBlocked({ manualBlockReason, requiredDependencyStatuses = [] }: TactTaskBlockingInput): boolean {
  return Boolean(manualBlockReason?.trim()) || requiredDependencyStatuses.some((status) => status !== 'done')
}

export function validateTaskTransition(input: TactTaskTransitionInput): TactTaskTransitionResult {
  const { from, to, channel, ownerAccepted, reason } = input
  if (from === to) return { kind: 'unchanged' }
  if (!allowedTargets[from].includes(to)) return { kind: 'rejected', code: 'invalid_transition' }
  if ((to === 'in_progress' || to === 'done') && isTaskBlocked(input)) {
    return { kind: 'rejected', code: 'task_blocked' }
  }

  const hasReason = Boolean(reason?.trim())
  if (to === 'done') {
    if (channel === 'agent') return { kind: 'rejected', code: 'agent_cannot_accept' }
    if (ownerAccepted !== true) return { kind: 'rejected', code: 'owner_acceptance_required' }
    if (!hasReason) return { kind: 'rejected', code: 'acceptance_reason_required' }
  }
  if (to === 'cancelled' && !hasReason) return { kind: 'rejected', code: 'cancellation_reason_required' }
  if ((from === 'done' || from === 'cancelled') && !hasReason) {
    return { kind: 'rejected', code: 'reopen_reason_required' }
  }

  return { kind: 'allowed' }
}
