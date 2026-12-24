import { setTimeout as sleep } from 'node:timers/promises'
import { type Config, VERSION } from './config.js'
import { ApiError, type ApiErrorBody, ToolError } from './errors.js'

const TIMEOUT_MS = 30_000
const MAX_JSON_BYTES = 10 * 1024 * 1024
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024
const MAX_WAIT_S = 60 // сколько всего можно прождать по Retry-After за один запрос
const MAX_REPEATS = 2

export type Json = Record<string, unknown>
export type Query = Record<string, string | number | undefined>
export type WriteMethod = 'POST' | 'PUT' | 'DELETE'

export interface Request {
  params?: Record<string, string>
  query?: Query
  body?: Json
}

/** Только чтение: это всё, что доступно инструменту до подтверждения. */
export interface Reader {
  get<T = Json>(path: string, req?: Omit<Request, 'body'>): Promise<T>
  image(path: string, req?: Omit<Request, 'body'>): Promise<Buffer>
}

export interface Writer extends Reader {
  send<T = Json>(method: WriteMethod, path: string, req?: Request): Promise<T | null>
}

export class Client {
  constructor(private readonly config: Config) {}

  /** Доступ к API на время одного вызова: отмена вызова клиентом прерывает и запросы. */
  reader(signal: AbortSignal): Reader {
    return {
      get: async <T>(path: string, req: Request = {}) => {
        const res = await this.request('GET', path, req, signal)
        return (await readJson(res)) as T
      },
      image: async (path, req = {}) => {
        const res = await this.request('GET', path, req, signal)
        if (!(res.headers.get('content-type') ?? '').startsWith('image/jpeg')) {
          await res.body?.cancel()
          throw new ToolError('API вернул не картинку JPEG — снимок не показан.')
        }
        const data = await readBody(res, MAX_IMAGE_BYTES)
        if (!data) {
          throw new ToolError(
            `Снимок больше ${MAX_IMAGE_BYTES / 1024 / 1024} МБ и не показан. Откройте его в кабинете, в карточке инцидента.`,
          )
        }
        if (data[0] !== 0xff || data[1] !== 0xd8) throw new ToolError('Файл снимка повреждён или это не JPEG.')
        return data
      },
    }
  }

  writer(signal: AbortSignal): Writer {
    return {
      ...this.reader(signal),
      send: async <T>(method: WriteMethod, path: string, req: Request = {}) => {
        const res = await this.request(method, path, req, signal)
        if (res.status === 204) return null
        return (await readJson(res)) as T
      },
    }
  }

  private async request(
    method: 'GET' | WriteMethod,
    path: string,
    req: Request,
    signal: AbortSignal,
  ): Promise<Response> {
    const url = this.config.apiUrl + fillPath(path, req.params) + queryString(req.query)
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.config.apiKey}`,
      Accept: 'application/json, image/jpeg',
      'User-Agent': `traceradar-mcp/${VERSION}`,
    }
    if (req.body) headers['Content-Type'] = 'application/json'

    let waited = 0
    for (let attempt = 0; ; attempt++) {
      const mayRepeat = attempt < MAX_REPEATS
      let res: Response
      try {
        res = await fetch(url, {
          method,
          headers,
          body: req.body ? JSON.stringify(req.body) : null,
          redirect: 'error', // ключ не должен уйти на другой адрес
          signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
        })
      } catch (err) {
        if (signal.aborted) throw new ToolError('Вызов отменён.')
        if (isRedirect(err)) {
          throw new ToolError('API ответил перенаправлением. Запрос остановлен: ключ на другой адрес не отправляется.')
        }
        if (method === 'GET' && mayRepeat) {
          await pause(0.3 * 3 ** attempt, signal)
          continue
        }
        throw networkError(err, method)
      }

      if (res.ok) return res
      if (res.status >= 500 && method === 'GET' && mayRepeat) {
        await res.body?.cancel()
        await pause(0.3 * 3 ** attempt, signal)
        continue
      }
      const error = await toApiError(res)
      if (res.status === 429 && mayRepeat && error.body.type !== 'ip_temporarily_blocked') {
        const wait = error.retryAfter ?? 1
        if (waited + wait <= MAX_WAIT_S) {
          waited += wait
          await pause(wait, signal)
          continue
        }
      }
      if (res.status >= 500 && method !== 'GET') error.body.message += ` ${UNKNOWN_OUTCOME}`
      throw error
    }
  }
}

const UNKNOWN_OUTCOME = 'Неизвестно, применилось ли изменение: прочитайте объект, прежде чем повторять.'

async function pause(seconds: number, signal: AbortSignal): Promise<void> {
  try {
    await sleep(seconds * 1000, undefined, { signal })
  } catch {
    throw new ToolError('Вызов отменён.')
  }
}

function isRedirect(err: unknown): boolean {
  const cause = err instanceof Error ? err.cause : undefined
  return cause instanceof Error && /redirect/i.test(cause.message)
}

function networkError(err: unknown, method: string): ToolError {
  const timedOut = err instanceof Error && err.name === 'TimeoutError'
  const code = (err as { cause?: { code?: unknown } } | null)?.cause?.code
  const text = timedOut
    ? `API не ответил за ${TIMEOUT_MS / 1000} с.`
    : `Не удалось связаться с API${typeof code === 'string' ? ` (${code})` : ''}. Проверьте интернет, прокси и TRACERADAR_API_URL.`
  return new ToolError(method === 'GET' ? text : `${text} ${UNKNOWN_OUTCOME}`)
}

export function fillPath(template: string, params: Record<string, string> = {}): string {
  return template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = params[name]
    if (!value || value === '.' || value === '..') throw new ToolError(`Не задан параметр ${name}.`)
    // «:» есть в ID каналов (telegram:<uuid>), в пути он допустим как есть
    return encodeURIComponent(value).replaceAll('%3A', ':')
  })
}

function queryString(query: Query = {}): string {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) if (v !== undefined) q.set(k, String(v))
  const s = q.toString()
  return s ? `?${s}` : ''
}

/** Тело ответа или null, если оно больше max. */
async function readBody(res: Response, max: number): Promise<Buffer | null> {
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for await (const chunk of res.body ?? []) {
      size += chunk.byteLength
      if (size > max) return null // выход из цикла сам закрывает поток
      chunks.push(chunk)
    }
  } catch {
    throw new ToolError('Ответ API оборвался. Если это было изменение, прочитайте объект, прежде чем повторять.')
  }
  return Buffer.concat(chunks)
}

async function readJson(res: Response): Promise<unknown> {
  const data = await readBody(res, MAX_JSON_BYTES)
  if (!data) throw new ToolError('Ответ API слишком большой. Уточните запрос фильтрами.')
  try {
    return JSON.parse(data.toString('utf8'))
  } catch {
    throw new ToolError('API вернул не JSON. Проверьте TRACERADAR_API_URL и прокси.')
  }
}

async function toApiError(res: Response): Promise<ApiError> {
  const seconds = Number(res.headers.get('retry-after'))
  const retryAfter = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : null
  let body: ApiErrorBody = { type: `http_${res.status}`, message: 'Ответ без описания ошибки.' }
  try {
    const raw = await readBody(res, MAX_JSON_BYTES)
    const e = (JSON.parse(raw?.toString('utf8') ?? '') as { error?: Partial<ApiErrorBody> }).error
    if (e && typeof e.type === 'string') body = { ...e, type: e.type, message: String(e.message ?? '') }
  } catch {
    // не JSON (например, страница прокси) — остаётся описание по статусу
  }
  return new ApiError(res.status, body, retryAfter)
}
