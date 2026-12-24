import { randomUUID } from 'node:crypto'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Input } from '@/components/ui/input'
import { getTactProject } from '@/lib/server/tact/queries'
import { summarizePlanProgress } from '@/lib/tact/progress'
import { ActionForm } from '../../_components/action-form'
import { CreateTaskForm, Field, Heading, History, linkStyle, Panel, TaskList, TextField } from '../../_components/ui'

export default async function TactProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const project = await getTactProject((await params).id)
  if (!project) notFound()

  return (
    <>
      <Link prefetch={false} href="/tact/projects" className={`${linkStyle} mb-4 inline-block text-sm`}>Все проекты</Link>
      <Heading title={project.title}>
        {project.objective && <p className="whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">{project.objective}</p>}
      </Heading>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="grid gap-4">
          {project.plans.map((plan) => {
            const tasks = project.tasks.filter((task) => task.plan_id === plan.id)
            const progress = summarizePlanProgress(tasks.map((task) => ({
              status: task.status,
              required: task.required,
              manualBlockReason: task.blocked_reason,
              requiredDependencyStatuses: task.dependency_statuses,
            })))
            return (
              <Panel key={plan.id} title={plan.title}>
                {plan.outcome && <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{plan.outcome}</p>}
                <p className="text-sm text-muted-foreground">
                  {progress.requiredTotal > 0 ? `Принято обязательных: ${progress.requiredDone} из ${progress.requiredTotal}`
                    : 'Обязательных задач нет'}
                  {' · '}На проверке: {progress.inReview}
                  {' · '}Заблокировано: {progress.blocked}
                  {' · '}Отменено: {progress.cancelled}
                </p>
                <TaskList tasks={tasks} empty="В плане пока нет задач." />
              </Panel>
            )
          })}
          <Panel title="Задачи без плана">
            <TaskList tasks={project.tasks.filter((task) => !task.plan_id)} empty="Задач без плана пока нет." />
          </Panel>
          <History events={project.history} />
        </div>
        <div className="grid gap-4">
          <Panel title="Новый план">
            <ActionForm requestId={randomUUID()} hidden={{ kind: 'create_plan', projectId: project.id }} submit="Создать план">
              <Field label="Название плана"><Input name="title" required maxLength={160} /></Field>
              <TextField label="Ожидаемый результат плана" name="outcome" />
            </ActionForm>
          </Panel>
          <Panel title="Новая задача">
            <CreateTaskForm projectId={project.id} plans={project.plans} />
          </Panel>
        </div>
      </div>
    </>
  )
}
