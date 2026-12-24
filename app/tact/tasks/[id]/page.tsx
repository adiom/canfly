import { randomUUID } from 'node:crypto'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { getTactTask, listTactDependencyOptions, type TactTask } from '@/lib/server/tact/queries'
import { validateTaskTransition } from '@/lib/tact/transitions'
import type { TactTaskStatus } from '@/lib/tact/types'
import { ActionForm } from '../../_components/action-form'
import { Field, Heading, History, linkStyle, Panel, priorityLabel, SelectField, statusLabel, TextField } from '../../_components/ui'

const transitionButtons: { to: TactTaskStatus; label: string }[] = [
  { to: 'done', label: 'Принять результат' },
  { to: 'review', label: 'Представить результат' },
  { to: 'in_progress', label: 'Начать работу' },
  { to: 'ready', label: 'Подготовить к работе' },
  { to: 'inbox', label: 'Вернуть во входящие' },
  { to: 'cancelled', label: 'Отменить задачу' },
]

function TransitionForms({ task, hasAcceptedDependents }: { task: TactTask; hasAcceptedDependents: boolean }) {
  const closed = task.status === 'done' || task.status === 'cancelled'
  const actions = transitionButtons.filter(({ to }) => {
    const validation = validateTaskTransition({
      from: task.status, to, channel: 'human', ownerAccepted: true, reason: 'основание',
    })
    return validation.kind === 'allowed'
  })

  return actions.map(({ to, label }, index) => {
    const reasonRequired = closed || to === 'done' || to === 'cancelled'
    const explanation = to === 'done' ? 'Основание приёмки' : closed ? 'Причина повторного открытия'
      : to === 'cancelled' ? 'Причина отмены' : 'Комментарий к переходу'
    const submit = closed ? 'Открыть повторно' : task.status === 'review' && to === 'in_progress' ? 'Вернуть в работу' : label
    if (task.blocked && ['done', 'in_progress', 'review'].includes(to)) {
      return <p key={to} className="text-sm text-muted-foreground">«{submit}» доступно после снятия блокировки.</p>
    }
    const form = (
      <ActionForm
        requestId={randomUUID()}
        hidden={{ kind: 'transition', taskId: task.id, expectedRevision: task.revision, target: to,
          ...(to === 'review' ? {} : { result: '' }), ...(reasonRequired || to === 'review' ? {} : { reason: '' }) }}
        submit={submit}
        secondary={index > 0}
      >
        {to === 'review' && <TextField label="Результат" name="result" value={task.result} required />}
        {(reasonRequired || to === 'review') && <TextField label={explanation} name="reason" required={reasonRequired} />}
        {(to === 'done' || (closed && hasAcceptedDependents)) && (
          <label className="flex items-start gap-2 text-sm">
            <input className="mt-0.5 size-4" type="checkbox" name="confirmed" value="yes" required />
            {to === 'done' ? 'Подтверждаю приёмку результата'
              : 'От этой задачи зависят принятые результаты. Подтверждаю повторное открытие.'}
          </label>
        )}
      </ActionForm>
    )
    return index === 0 ? <div key={to}>{form}</div> : (
      <details key={to} className="space-y-3 border-t pt-3">
        <summary className="cursor-pointer text-sm font-medium">{submit}</summary>
        {form}
      </details>
    )
  })
}

export default async function TactTaskPage({ params }: { params: Promise<{ id: string }> }) {
  const data = await getTactTask((await params).id)
  if (!data) notFound()
  const { task, related, history } = data
  const open = task.status !== 'done' && task.status !== 'cancelled'
  const candidates = open ? await listTactDependencyOptions(task.id) : []
  const hidden = { taskId: task.id, expectedRevision: task.revision }
  const prerequisites = related.filter(({ relation }) => relation === 'requires')
  const dependents = related.filter(({ relation }) => relation === 'dependent')

  return (
    <>
      <div className="mb-4 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <Link prefetch={false} href="/tact/tasks" className={linkStyle}>Все задачи</Link>
        {task.project_id && (
          <Link prefetch={false} href={`/tact/projects/${task.project_id}`}
            className={`${linkStyle} [overflow-wrap:anywhere]`}>{task.project_title}</Link>
        )}
        {task.plan_title && <span className="text-muted-foreground [overflow-wrap:anywhere]">{task.plan_title}</span>}
      </div>
      <Heading title={task.title}>
        <div className="flex flex-wrap gap-2">
          <Badge variant="secondary">{statusLabel[task.status]}</Badge>
          {task.priority && <Badge variant="outline">Приоритет: {priorityLabel[task.priority]}</Badge>}
          {task.blocked && open && <Badge variant="outline">Заблокирована</Badge>}
        </div>
      </Heading>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="grid gap-4">
          <Panel title="Следующий шаг">
            <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{task.next_action || 'Следующий шаг не указан.'}</p>
            <h3 className="text-sm font-medium">Критерий приёмки</h3>
            <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{task.acceptance || 'Критерий не указан.'}</p>
            {task.result && <>
              <h3 className="text-sm font-medium">Представленный результат</h3>
              <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{task.result}</p>
            </>}
          </Panel>
          <Panel title="Действия">
            <div key={task.revision} className="space-y-3"><TransitionForms task={task} hasAcceptedDependents={dependents.some((dependent) => dependent.status === 'done')} /></div>
          </Panel>
          <History events={history} />
        </div>
        <div className="grid gap-4">
          <Panel title="Назначение">
            <p className="text-sm text-muted-foreground">
              {task.planned_on ?? (task.planned_week ? `Неделя с ${task.planned_week}` : 'День или неделя не назначены.')}
            </p>
            {open && (
              <div key={task.revision} className="space-y-4">
                <ActionForm requestId={randomUUID()} hidden={{ ...hidden, kind: 'schedule', mode: 'day' }} submit="Назначить день">
                  <Field label="Дата работы"><Input name="date" type="date" defaultValue={task.planned_on ?? ''} required /></Field>
                </ActionForm>
                <ActionForm requestId={randomUUID()} hidden={{ ...hidden, kind: 'schedule', mode: 'week' }} submit="Назначить неделю">
                  <Field label="Понедельник нужной недели"><Input name="date" type="date" defaultValue={task.planned_week ?? ''} required /></Field>
                </ActionForm>
                {(task.planned_on || task.planned_week) && (
                  <ActionForm requestId={randomUUID()} hidden={{ ...hidden, kind: 'schedule', mode: 'none' }} submit="Снять назначение" secondary />
                )}
              </div>
            )}
          </Panel>
          <Panel title="Блокировки и зависимости">
            {task.blocked_reason && <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{task.blocked_reason}</p>}
            {open && (
              <ActionForm key={`block-${task.revision}`} requestId={randomUUID()} hidden={{ ...hidden, kind: 'block' }}
                submit="Сохранить блокировку" secondary>
                <TextField label="Причина блокировки (пусто, чтобы снять)" name="reason" value={task.blocked_reason} />
              </ActionForm>
            )}
            <h3 className="text-sm font-medium">Требуемые задачи</h3>
            {prerequisites.length === 0 ? <p className="text-sm text-muted-foreground">Зависимостей нет.</p> : (
              <ul className="space-y-3">
                {prerequisites.map((other) => (
                  <li key={other.id} className="space-y-2 text-sm [overflow-wrap:anywhere]">
                    <Link prefetch={false} href={`/tact/tasks/${other.id}`} className={linkStyle}>{other.title}</Link>
                    <span className="text-muted-foreground"> · {statusLabel[other.status]}</span>
                    {open && (
                      <ActionForm key={task.revision} requestId={randomUUID()}
                        hidden={{ ...hidden, kind: 'dependency', operation: 'remove', requiresTaskId: other.id }}
                        submit="Снять зависимость" secondary>
                        <Field label="Причина снятия зависимости"><Input name="reason" maxLength={3800} required /></Field>
                      </ActionForm>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {open && candidates.length > 0 && (
              <ActionForm key={`dependency-${task.revision}`} requestId={randomUUID()}
                hidden={{ ...hidden, kind: 'dependency', operation: 'add' }} submit="Добавить зависимость" secondary>
                <SelectField label="Требуемая задача" name="requiresTaskId" value="" required>
                  <option value="" disabled>Выберите задачу</option>
                  {candidates.map((other) => <option key={other.id} value={other.id}>{other.title} · {statusLabel[other.status]}</option>)}
                </SelectField>
              </ActionForm>
            )}
            {dependents.length > 0 && <>
              <h3 className="text-sm font-medium">Зависят от этой задачи</h3>
              <ul className="space-y-2 text-sm">
                {dependents.map((other) => (
                  <li key={other.id} className="[overflow-wrap:anywhere]">
                    <Link prefetch={false} href={`/tact/tasks/${other.id}`} className={linkStyle}>{other.title}</Link>
                    <span className="text-muted-foreground"> · {statusLabel[other.status]}</span>
                  </li>
                ))}
              </ul>
            </>}
          </Panel>
        </div>
      </div>
    </>
  )
}
