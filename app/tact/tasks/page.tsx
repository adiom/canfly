import Link from 'next/link'
import { buttonVariants } from '@/components/ui/button'
import { listTactTasks } from '@/lib/server/tact/queries'
import { CreateTaskForm, Heading, Panel, TaskList } from '../_components/ui'

const filters = [
  { id: 'open', label: 'Открытые', href: '/tact/tasks' },
  { id: 'closed', label: 'Завершённые', href: '/tact/tasks?status=closed' },
  { id: 'all', label: 'Все', href: '/tact/tasks?status=all' },
] as const

export default async function TactTasksPage({ searchParams }: {
  searchParams: Promise<{ status?: string | string[] }>
}) {
  const { status } = await searchParams
  const filter = status === 'all' || status === 'closed' ? status : 'open'
  const tasks = await listTactTasks(filter)

  return (
    <>
      <Heading title="Задачи" />
      <nav aria-label="Фильтр задач" className="mb-5 flex flex-wrap gap-2">
        {filters.map(({ id, label, href }) => (
          <Link key={id} href={href} prefetch={false} aria-current={id === filter ? 'page' : undefined}
            className={buttonVariants({ variant: id === filter ? 'secondary' : 'outline' })}>{label}</Link>
        ))}
      </nav>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel title="Список задач"><TaskList tasks={tasks} empty="В этом списке пока нет задач." /></Panel>
        <div id="new-task" className="scroll-mt-4">
          <Panel title="Новая задача без проекта"><CreateTaskForm /></Panel>
        </div>
      </div>
    </>
  )
}
