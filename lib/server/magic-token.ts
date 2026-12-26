import { dbQuery, dbQueryOne } from '@/lib/db'
import { checkRateLimit } from '@/lib/server/rate-limit'
import { createHash, createHmac } from 'node:crypto'

interface MagicTokenData {
  email: string
  userId: string
}

/** Сколько неудачных попыток ввода кода допускается на один email */
export const MAX_MAGIC_ATTEMPTS = 5

export function storedMagicToken(token: string, email?: string): string | null {
  const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET
  if (!secret) return null
  return `h1:${createHmac('sha256', secret).update(JSON.stringify(['canfly-magic', email ?? null, token])).digest('base64url')}`
}

interface ConsumeOptions {
  /**
   * Email, введённый пользователем вместе с кодом. Сверяется внутри SQL —
   * иначе подбор идёт против всего пула активных токенов, а не против одного
   * адреса. Для входа по ссылке не нужен: там токен длинный.
   */
  expectedEmail?: string
  /** true — искать по link_token (вход по ссылке), иначе по 8-значному коду */
  byLink?: boolean
  /**
   * Хеш сетевого адреса из `rateLimitNetworkSubject`. Без него сетевой лимит
   * не применяется: общий бакет позволил бы чужим промахам закрыть вход всем.
   */
  networkSubject?: string | null
}

/** Сколько вводов кода допускается с одного сетевого адреса за минуту */
export const MAX_MAGIC_CODES_PER_NETWORK = 30

/**
 * Проверяет и **гасит** magic-токен. Единственная точка, где токен превращается
 * в право на сессию: вызывается только из Credentials.authorize.
 *
 * Погашение атомарное — used выставляется тем же запросом, который проверяет
 * условия. Раньше между SELECT и UPDATE было окно, в которое пролезали два
 * параллельных запроса с одним кодом.
 */
export async function validateAndConsumeMagicToken(
  token: string,
  options: ConsumeOptions = {},
): Promise<MagicTokenData | null> {
  if (!token) return null

  const { expectedEmail, byLink = false, networkSubject } = options
  if (byLink ? !/^[0-9a-f]{64}$/i.test(token) : !expectedEmail || !/^\d{8}$/.test(token)) return null
  // Ссылка несёт 256 бит случайности: подбор нереален, поэтому вход по ссылке
  // не лимитируется вовсе. Общий для всех бакет здесь недопустим — достаточно
  // потока неверных кодов, чтобы никто не смог войти.
  if (!byLink && expectedEmail) {
    if (networkSubject) {
      const networkLimit = await checkRateLimit({
        bucket: 'magic-code-network', subject: networkSubject, limit: MAX_MAGIC_CODES_PER_NETWORK, windowSeconds: 60,
      })
      if (!networkLimit.allowed) return null
    }
    const emailLimit = await checkRateLimit({
      bucket: 'magic-code-email', subject: createHash('sha256').update(expectedEmail).digest('hex'),
      limit: MAX_MAGIC_ATTEMPTS, windowSeconds: 60,
    })
    if (!emailLimit.allowed) return null
  }
  const column = byLink ? 'link_token' : 'token'

  const record = await dbQueryOne<{ email: string }>(
    `UPDATE magic_tokens
        SET used = true
      WHERE ${column} IN ($1, $3)
        AND used = false
        AND expires_at > NOW()
        AND attempts < ${MAX_MAGIC_ATTEMPTS}
        AND ($2::text IS NULL OR email = $2)
        AND NOT EXISTS (SELECT 1 FROM users WHERE users.email = magic_tokens.email AND is_deleted IS TRUE)
      RETURNING email`,
    [token, expectedEmail ?? null, storedMagicToken(token, byLink ? undefined : expectedEmail)],
  )

  if (!record) {
    // Промах по коду — засчитываем попытку всем активным токенам этого email.
    // Без email (вход по ссылке) считать нечего: там подбор нереален.
    if (expectedEmail) {
      await dbQuery(
        `UPDATE magic_tokens
            SET attempts = attempts + 1
          WHERE email = $1
            AND used = false
            AND expires_at > NOW()`,
        [expectedEmail],
      )
    }
    return null
  }

  const { email } = record

  let existing = await dbQueryOne<{ id: string }>(
    'SELECT id FROM users WHERE email = $1 AND is_deleted IS NOT TRUE LIMIT 1',
    [email],
  )

  if (!existing) {
    const handle = `user-${crypto.randomUUID().slice(0, 8)}`
    const created = await dbQueryOne<{ id: string }>(
      `INSERT INTO users (email, handle, display_name)
       VALUES ($1, $2, $3)
       ON CONFLICT (email) DO NOTHING
       RETURNING id`,
      [email, handle, handle],
    )
    if (!created) return null
    existing = created
  }

  return { email, userId: existing.id }
}
