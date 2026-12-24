export type TactTaskStatus = 'inbox' | 'ready' | 'in_progress' | 'review' | 'done' | 'cancelled'

export type TactPlanStatus = 'draft' | 'active' | 'paused' | 'completed' | 'cancelled'

export type TactPriority = 'high' | 'medium' | 'low'

export type TactTaskPriority = TactPriority | null

export interface TactTaskBlockingInput {
  readonly manualBlockReason?: string | null
  readonly requiredDependencyStatuses?: readonly TactTaskStatus[]
}
