/**
 * Данные API недоверенные: названия, тексты и ответы чужих сайтов может написать кто угодно.
 * Здесь из них убирается невидимое, скрываются секреты, а длинное обрезается.
 */

export const MASK = '••••••'

// Управляющие последовательности терминала целиком (CSI, OSC и одиночные), чтобы не оставалось «[31m»
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u009b[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[@-Z\\-_]/g
// Управляющие, форматирующие (в т. ч. bidi, нулевой ширины, теги), частные, непарные суррогаты,
// вариационные селекторы и символы-заполнители, которые выглядят пустыми
const INVISIBLE =
  /(?![\n\t])[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u3164\ufe00-\ufe0f\uffa0\u{e0000}-\u{e0fff}]/gu

export function cleanText(s: string): string {
  return s
    .replace(ANSI, '')
    .replace(/\r\n?|[\u0085\u2028\u2029]/g, '\n')
    .replace(INVISIBLE, '')
}

export type SecretKind = 'webhook' | 'heartbeat' | 'request'

const SECRET_NOTES: Record<SecretKind, string> = {
  webhook: 'Секрет подписи вебхука скрыт: он есть в кабинете, раздел «Вебхуки» проекта.',
  heartbeat: 'Адрес сигнала heartbeat скрыт (это секрет): он есть в кабинете, в карточке сервера.',
  request:
    'Тело запроса и значения заголовков проверки скрыты: в них бывают пароли и токены. Они видны в кабинете, в настройках сервера.',
}

export function secretNotes(kinds: ReadonlySet<SecretKind>): string[] {
  return [...kinds].map((k) => SECRET_NOTES[k])
}

/** Копия данных без невидимых символов, секретов и встроенных картинок. */
export function sanitize(value: unknown, masked: Set<SecretKind>): unknown {
  if (typeof value === 'string') return cleanString(value, masked)
  if (Array.isArray(value)) return value.map((v) => sanitize(v, masked))
  if (value === null || typeof value !== 'object') return value

  const src = value as Record<string, unknown>
  const isServer = 'auth_password_set' in src
  return Object.fromEntries(
    Object.entries(src).map(([key, v]) => {
      const name = cleanText(key)
      if (typeof v === 'string' && v !== '') {
        if (key === 'secret') return [name, mask('webhook', masked)]
        if (key === 'heartbeat_url') return [name, mask('heartbeat', masked)]
        if (key === 'body' && isServer) return [name, mask('request', masked)]
      }
      if (key === 'headers' && isServer && Array.isArray(v)) {
        return [
          name,
          v.map((h) => ({ name: sanitize((h as { name?: unknown }).name, masked), value: mask('request', masked) })),
        ]
      }
      return [name, sanitize(v, masked)]
    }),
  )
}

function mask(kind: SecretKind, masked: Set<SecretKind>): string {
  masked.add(kind)
  return MASK
}

function cleanString(raw: string, masked: Set<SecretKind>): string {
  if (raw.startsWith('data:') && raw.length > 200) return '[встроенная картинка не показана]'
  // Те же секреты могут попасться внутри текста: в команде диагностики, комментарии, журнале
  return cleanText(raw)
    .replace(/whsec_[A-Za-z0-9_-]{8,}/g, () => mask('webhook', masked))
    .replace(/(hb\.traceradar\.ru\/p\/)[A-Za-z0-9_-]{8,}/g, (_, head: string) => head + mask('heartbeat', masked))
}

export const MAX_CHARS = 30_000

// Эти списки идут от старого к новому: при обрезке важнее конец
const KEEP_TAIL = new Set(['events', 'points', 'days'])

// Сначала укорачиваем длинные тексты, потом списки: [символов в строке, элементов в списке]
const STEPS: readonly (readonly [number, number])[] = [
  [Infinity, Infinity],
  [8000, Infinity],
  [3000, Infinity],
  [3000, 100],
  [1500, 50],
  [800, 30],
  [400, 20],
  [200, 10],
  [100, 5],
  [50, 2],
]

/** JSON не длиннее limit символов и список того, что в него не вошло. */
export function fit(value: unknown, limit = MAX_CHARS): { json: string; cuts: string[] } {
  let json = ''
  let cuts = new Set<string>()
  for (const [maxString, maxItems] of STEPS) {
    cuts = new Set()
    json = JSON.stringify(shrink(value, maxString, maxItems, '', cuts)) ?? 'null'
    if (json.length <= limit) return { json, cuts: summarize(cuts) }
  }
  cuts.add('ответ обрезан посередине, JSON неполный')
  return { json: json.slice(0, limit), cuts: summarize(cuts) }
}

function summarize(cuts: Set<string>): string[] {
  const all = [...cuts]
  return all.length > 6 ? [...all.slice(0, 6), `и ещё ${all.length - 6}`] : all
}

function shrink(v: unknown, maxString: number, maxItems: number, path: string, cuts: Set<string>): unknown {
  if (typeof v === 'string') {
    if (v.length <= maxString) return v
    cuts.add(`${path || 'текст'}: длинный текст обрезан до ${maxString} символов`)
    return `${v.slice(0, maxString).toWellFormed()}… [обрезано, всего ${v.length} символов]`
  }
  if (Array.isArray(v)) {
    let items: unknown[] = v
    if (v.length > maxItems) {
      const tail = KEEP_TAIL.has(path.split('.').at(-1) ?? '')
      items = tail ? v.slice(-maxItems) : v.slice(0, maxItems)
      cuts.add(`${path || 'список'}: ${tail ? 'последние' : 'первые'} ${maxItems} из ${v.length}`)
    }
    return items.map((x) => shrink(x, maxString, maxItems, path, cuts))
  }
  if (v === null || typeof v !== 'object') return v
  return Object.fromEntries(
    Object.entries(v).map(([k, x]) => {
      // Путь попадает в наш текст, а имя поля — чужие данные
      const safe = /^[a-z][a-z0-9_]{0,39}$/i.test(k) ? k : '*'
      return [k, shrink(x, maxString, maxItems, path ? `${path}.${safe}` : safe, cuts)]
    }),
  )
}
