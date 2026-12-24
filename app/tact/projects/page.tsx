import { randomUUID } from 'node:crypto'
import Link from 'next/link'
import { Input } from '@/components/ui/input'
import { listTactProjects } from '@/lib/server/tact/queries'
import { ActionForm } from '../_components/action-form'
import { Field, Heading, linkStyle, Panel, TextField } from '../_components/ui'

export default async function TactProjectsPage() {
  const projects = await listTactProjects()
  return (
    <>
      <Heading title="Проекты" />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel title="Список проектов">
          {projects.length === 0 ? <p className="text-sm text-muted-foreground">Проектов пока нет.</p> : (
            <ul className="divide-y">
              {projects.map((project) => (
                <li key={project.id} className="space-y-1 py-3 first:pt-0 last:pb-0 [overflow-wrap:anywhere]">
                  <Link prefetch={false} href={`/tact/projects/${project.id}`} className={linkStyle}>{project.title}</Link>
                  {project.objective && <p className="line-clamp-2 text-sm">{project.objective}</p>}
                  <p className="text-sm text-muted-foreground">Задач: {project.task_count} · Заблокировано: {project.blocked_count}</p>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title="Новый проект">
          <ActionForm requestId={randomUUID()} hidden={{ kind: 'create_project' }} submit="Создать проект">
            <Field label="Название проекта"><Input name="title" required maxLength={160} /></Field>
            <TextField label="Цель проекта" name="objective" />
          </ActionForm>
        </Panel>
      </div>
    </>
  )
}
