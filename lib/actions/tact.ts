'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { tactCommandSchema } from '@/lib/schemas/tact'
import { getTactOwner } from '@/lib/server/tact/auth'
import { executeTactCommand, type TactCommandResult } from '@/lib/server/tact/commands'

type ErrorCode = Extract<TactCommandResult, { ok: false }>['code']
const messages: Record<ErrorCode, string> = {
  forbidden: 'Нет доступа к Canfly Tact.',
  not_found: 'Объект недоступен.',
  revision_conflict: 'Задача изменилась в другой вкладке. Скопируйте введённый текст и откройте актуальную карточку.',
  idempotency_conflict: 'Этот запрос уже выполнен с другими данными. Откройте актуальную карточку.',
  invalid_transition: 'Этот переход недоступен.',
  task_blocked: 'Снимите ручную блокировку и дождитесь приёмки необходимых задач.',
  agent_cannot_accept: 'Этот результат может принять только владелец.',
  owner_acceptance_required: 'Подтвердите приёмку результата.',
  acceptance_reason_required: 'Укажите основание приёмки.',
  cancellation_reason_required: 'Укажите причину отмены.',
  reopen_reason_required: 'Укажите причину повторного открытия.',
  reopen_confirmation_required: 'Подтвердите повторное открытие: от задачи зависят уже принятые результаты.',
  dependency_reason_required: 'Укажите причину снятия зависимости.',
  dependency_cycle: 'Эта зависимость создаёт цикл.',
  result_required: 'Опишите результат, который передаёте на проверку.',
  task_closed: 'Сначала откройте задачу повторно.',
}

export async function submitTactCommand(
  _state: { message: string; error?: boolean },
  form: FormData,
): Promise<{ message: string; error?: boolean }> {
  const owner = await getTactOwner()
  if (!owner) return { message: messages.forbidden, error: true }

  const input = Object.fromEntries(form)
  const command = tactCommandSchema.safeParse({
    ...input,
    period: { mode: input.mode, date: input.date },
  })
  if (!command.success) {
    return { message: 'Проверьте поля формы. Начало недели должно выпадать на понедельник.', error: true }
  }

  let result: TactCommandResult
  try {
    result = await executeTactCommand(owner.userId, command.data)
  } catch {
    console.error('[tact] Сбой сохранения команды')
    return { message: 'Не удалось сохранить. Повторите отправку, чтобы проверить результат.', error: true }
  }
  if (!result.ok) return { message: messages[result.code], error: true }

  revalidatePath('/tact', 'layout')
  if (command.data.kind === 'create_project') redirect(`/tact/projects/${result.receipt.id}`)
  if (command.data.kind === 'create_task') redirect(`/tact/tasks/${result.receipt.id}`)
  return { message: 'Сохранено.' }
}
