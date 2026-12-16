'use client'

import { useState, useTransition } from 'react'
import Image from 'next/image'

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  generatePortraitAction, listPortraitsAction, savePortraitPromptAction, updatePortraitAvatarAction,
} from '@/lib/actions/studio-character-portraits'
import { portraitPromptLimit, type CharacterPortrait } from '@/lib/schemas/character-portrait'
import { inputClass } from './shared'

const statusLabels: Record<CharacterPortrait['status'], string> = {
  pending: 'Генерация начата',
  ready: 'Готово',
  failed: 'Banita отклонила запрос',
  unknown: 'Результат неизвестен. Проверьте галерею Banita перед повтором.',
}

type History = Awaited<ReturnType<typeof listPortraitsAction>>

export function CharacterPortraits({ characterId, initialAvatar, initialPrompt, initialHistory, canGenerate }: {
  characterId: string
  initialAvatar: string | null
  initialPrompt: string
  initialHistory: History
  canGenerate: boolean
}) {
  const [avatar, setAvatar] = useState(initialAvatar)
  const [avatarInput, setAvatarInput] = useState(initialAvatar ?? '')
  const [prompt, setPrompt] = useState(initialPrompt)
  const [savedPrompt, setSavedPrompt] = useState(initialPrompt)
  const [confirmed, setConfirmed] = useState(false)
  const [history, setHistory] = useState(initialHistory)
  const [feedback, setFeedback] = useState('')
  const [isPending, startTransition] = useTransition()

  function run(action: () => Promise<void>, fallback = 'Не удалось выполнить действие. Обновите страницу и проверьте результат.') {
    setFeedback('')
    startTransition(async () => {
      try {
        await action()
      } catch {
        setFeedback(fallback)
      }
    })
  }

  function changeAvatar(source: { avatar: string | null } | { portraitId: string }) {
    run(async () => {
      const result = await updatePortraitAvatarAction(characterId, avatar, source)
      if ('error' in result) return setFeedback(result.error ?? 'Не удалось изменить аватар')
      setAvatar(result.avatar)
      setAvatarInput(result.avatar ?? '')
      setFeedback('Аватар обновлён')
    })
  }

  function generate() {
    if (!confirmed || isPending) return
    setConfirmed(false)
    run(async () => {
      const result = await generatePortraitAction(characterId, {
        requestId: crypto.randomUUID(), prompt, publishToBanita: true,
      })
      if (result.error) return setFeedback(result.error)
      setHistory(await listPortraitsAction(characterId))
      if (result.portrait) setFeedback(statusLabels[result.portrait.status])
    }, 'Результат не подтверждён. Обновите историю и проверьте галерею Banita перед повтором.')
  }

  return (
    <div className="space-y-4 rounded-xl border border-neutral-200 bg-white/50 p-4">
      <h3 className="font-semibold">Портрет</h3>
      <div className="flex items-end gap-3">
        <Avatar className="h-12 w-12 shrink-0">
          <AvatarImage src={avatar ?? undefined} alt="Текущий аватар" />
          <AvatarFallback>—</AvatarFallback>
        </Avatar>
        <div className="flex-1 space-y-1.5">
          <Label htmlFor="portrait-avatar">Аватар (URL)</Label>
          <Input id="portrait-avatar" value={avatarInput} maxLength={2000} disabled={isPending}
            onChange={(event) => setAvatarInput(event.target.value)} className={inputClass} />
        </div>
        <Button type="button" variant="outline" size="sm" disabled={isPending || avatarInput.trim() === (avatar ?? '')}
          onClick={() => changeAvatar({ avatar: avatarInput.trim() || null })}>Сохранить URL</Button>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="portrait-prompt">Промпт для портрета</Label>
        <Textarea id="portrait-prompt" value={prompt} rows={5} maxLength={portraitPromptLimit} disabled={isPending}
          onChange={(event) => { setPrompt(event.target.value); setConfirmed(false) }} className={inputClass} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" disabled={isPending || prompt.trim() === savedPrompt}
          onClick={() => run(async () => {
            const saved = await savePortraitPromptAction(characterId, prompt)
            setPrompt(saved)
            setSavedPrompt(saved)
            setFeedback('Промпт сохранён')
          })}>Сохранить промпт</Button>
        <Button type="button" variant="outline" size="sm" disabled={!prompt.trim()}
          onClick={() => run(async () => {
            await navigator.clipboard.writeText(prompt.trim())
            setFeedback('Промпт скопирован')
          }, 'Не удалось скопировать промпт.')}>Скопировать промпт</Button>
      </div>
      {canGenerate ? (
        <div className="space-y-2">
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={confirmed} disabled={isPending || !prompt.trim()}
              onChange={(event) => setConfirmed(event.target.checked)} />
            <span>Подтверждаю, что промпт и картинка попадут в публичную галерею Banita. Аватар Canfly не изменится.</span>
          </label>
          <Button type="button" size="sm" onClick={generate} disabled={isPending || !confirmed || !prompt.trim()}>
            Сгенерировать
          </Button>
        </div>
      ) : <p className="text-sm text-neutral-600">Генерация Banita не настроена.</p>}
      <p role="status" className="text-sm text-neutral-700">{isPending ? 'Выполняется…' : feedback}</p>
      <div className="flex items-center justify-between gap-2">
        <h4 className="font-medium">История портретов</h4>
        <Button type="button" variant="ghost" size="sm" disabled={isPending} onClick={() => run(async () => {
          setHistory(await listPortraitsAction(characterId))
        })}>Обновить историю</Button>
      </div>
      {history.items.length === 0 && <p className="text-sm text-neutral-600">Вариантов пока нет.</p>}
      <ul className="grid gap-3 sm:grid-cols-2">
        {history.items.map((portrait) => (
          <li key={portrait.id} className="min-w-0 space-y-2 rounded-xl border border-neutral-200 p-3">
            {portrait.imageUrl && <Image src={portrait.imageUrl} alt="Сгенерированный портрет" width={512} height={512}
              unoptimized className="aspect-square w-full rounded-lg object-contain" />}
            <p className="text-sm">{statusLabels[portrait.status]} · <time dateTime={portrait.createdAt}>
              {new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Moscow' }).format(new Date(portrait.createdAt))}
            </time></p>
            <details className="text-sm">
              <summary className="cursor-pointer">Промпт варианта</summary>
              <p className="mt-1 whitespace-pre-wrap break-words">{portrait.prompt}</p>
            </details>
            {portrait.imageUrl && (avatar === portrait.imageUrl ? <p className="text-sm">Текущий аватар</p> : (
              <Button type="button" variant="outline" size="sm" disabled={isPending}
                onClick={() => changeAvatar({ portraitId: portrait.id })}>Сделать аватаром</Button>
            ))}
          </li>
        ))}
      </ul>
      {history.next && <Button type="button" variant="outline" size="sm" disabled={isPending}
        onClick={() => run(async () => {
          const more = await listPortraitsAction(characterId, history.next ?? undefined)
          setHistory({ items: [...history.items, ...more.items], next: more.next })
        })}>Показать ещё</Button>}
    </div>
  )
}
