export async function readBoundedText(message: Request | Response, limit: number): Promise<string | null> {
  const reader = message.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let text = ''
  try {
    if (Number(message.headers.get('content-length')) > limit) return null
    while (true) {
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      bytes += value.byteLength
      if (bytes > limit) return null
      text += decoder.decode(value, { stream: true })
    }
  } catch {
    return null
  } finally {
    void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}
