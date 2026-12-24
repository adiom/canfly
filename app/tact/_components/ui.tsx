import { randomUUID } from 'node:crypto'
import Link from 'next/link'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import type { TactEvent, TactTask } from '@/lib/server/tact/queries'
import type { TactPriority, TactTaskStatus } from '@/lib/tact/types'
import { ActionForm } from './action-form'

export const statusLabel: Record<TactTaskStatus, string> = {
  inbox: 'Входящие', ready: 'Готова к работе', in_progress: 'В работе',
  review: 'На проверке', done: 'Принята', cancelled: 'Отменена',
}

export const priorityLabel: Record<TactPriority, string> = {
  high: 'Высокий', medium: 'Средний', low: 'Низкий',
}

export const linkStyle = 'rounded-sm font-medium underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring'

export function Heading({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <header className="mb-6 space-y-2">
      <h1 className="text-3xl font-semibold tracking-tight [overflow-wrap:anywhere]">{title}</h1>
      {children}
    </header>
  )
}

export function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card className="min-w-0 gap-4 py-5">
      <CardHeader><CardTitle><h2 className="[overflow-wrap:anywhere]">{title}</h2></CardTitle></CardHeader>
      <CardContent className="space-y-4">{children}</CardContent>
    </Card>
  )
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="grid min-w-0 gap-1.5 text-sm font-medium">{label}{children}</label>
}

export function TextField({ label, name, value, required }: {
  label: string; name: string; value?: string | null; required?: boolean
}) {
  return <Field label={label}><Textarea name={name} defaultValue={value ?? ''} required={required} maxLength={4000} /></Field>
}

export function SelectField({ label, name, value, required, children }: {
  label: string; name: string; value?: string; required?: boolean; children: React.ReactNode
}) {
  return (
    <Field label={label}>
      <select
        className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 text-base outline-ring md:text-sm"
        name={name} defaultValue={value} required={required}
      >
        {children}
      </select>
    </Field>
  )
}

export function CreateTaskForm({ projectId = '', plans = [] }: {
  projectId?: string; plans?: { id: string; title: string }[]
}) {
  return (
    <ActionForm requestId={randomUUID()} hidden={{ kind: 'create_task', projectId, ...(plans.length ? {} : { planId: '' }) }} submit="Создать задачу">
      <Field label="Название задачи"><Input name="title" required maxLength={160} /></Field>
      {plans.length > 0 && (
        <SelectField label="План" name="planId" value="">
          <option value="">Без плана</option>
          {plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.title}</option>)}
        </SelectField>
      )}
      <TextField label="Следующий шаг" name="nextAction" />
      <TextField label="Критерий приёмки" name="acceptance" />
      <SelectField label="Приоритет" name="priority" value="">
        <option value="">Без приоритета</option>
        {Object.entries(priorityLabel).map(([value, name]) => <option value={value} key={value}>{name}</option>)}
      </SelectField>
      <SelectField label="Обязательная задача" name="required" value="yes">
        <option value="yes">Да</option><option value="no">Нет</option>
      </SelectField>
    </ActionForm>
  )
}

export function TaskList({ tasks, empty }: { tasks: TactTask[]; empty: string }) {
  if (!tasks.length) return <p className="text-sm text-muted-foreground">{empty}</p>

  return (
    <ul className="divide-y">
      {tasks.map((task) => (
        <li key={task.id} className="grid gap-1.5 py-3 first:pt-0 last:pb-0 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <Link prefetch={false} href={`/tact/tasks/${task.id}`} className={linkStyle}>{task.title}</Link>
            <div className="flex flex-wrap gap-1">
              <Badge variant="secondary">{statusLabel[task.status]}</Badge>
              {task.blocked && task.status !== 'done' && task.status !== 'cancelled' && <Badge variant="outline">Заблокирована</Badge>}
            </div>
          </div>
          <p className="text-sm text-muted-foreground">
            {[task.project_title, task.plan_title, task.planned_on,
              task.planned_week ? `неделя с ${task.planned_week}` : null].filter(Boolean).join(' · ') || 'Без проекта и назначения'}
          </p>
          <p className="text-sm">{task.next_action || 'Следующий шаг не указан'}</p>
        </li>
      ))}
    </ul>
  )
}

const eventLabels: Record<string, string> = {
  create_project: 'Создан проект', create_plan: 'Создан план', create_task: 'Создана задача',
  schedule: 'Изменено назначение', block: 'Изменена блокировка', dependency: 'Изменена зависимость',
  transition: 'Изменён статус',
}

export function History({ events }: { events: TactEvent[] }) {
  return (
    <Panel title="Последние события">
      {events.length === 0 ? <p className="text-sm text-muted-foreground">История пуста.</p> : (
        <ol className="divide-y">
          {events.map((event) => (
            <li key={event.id} className="space-y-1 py-3 first:pt-0 last:pb-0 [overflow-wrap:anywhere]">
              <p className="text-xs text-muted-foreground">{event.occurred_at} · Владелец</p>
              <p className="text-sm font-medium">
                {event.from_status && event.to_status
                  ? `${statusLabel[event.from_status]} → ${statusLabel[event.to_status]}`
                  : eventLabels[event.event_type]}
              </p>
              {event.result && <p className="whitespace-pre-wrap text-sm">{event.result}</p>}
              {event.detail && <p className="whitespace-pre-wrap text-sm">{event.detail}</p>}
            </li>
          ))}
        </ol>
      )}
    </Panel>
  )
}
