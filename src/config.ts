import { readFileSync } from 'node:fs'

export const DEFAULT_API_URL = 'https://api.traceradar.ru/api/external/v1'

export const VERSION: string = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
).version

export const TOOLSETS = [
  'servers',
  'incidents',
  'status_pages',
  'webhooks',
  'notifications',
  'calls',
  'activity',
] as const
export type Toolset = (typeof TOOLSETS)[number]

export interface Config {
  apiKey: string
  apiUrl: string
  readOnly: boolean
  skipConfirm: boolean
  toolsets: ReadonlySet<Toolset>
  /** Настройка не годится для запросов: сервер работает, но на каждый вызов отвечает этим текстом. */
  problem: string | null
  /** Не мешает работать, но пользователю стоит знать. */
  warnings: string[]
}

const isOff = (v: string) => ['', '0', 'false', 'no', 'off'].includes(v.trim().toLowerCase())
const isOn = (v: string) => ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase())

export function loadConfig(env: Record<string, string | undefined>): Config {
  const warnings: string[] = []
  const apiKey = (env.TRACERADAR_API_KEY ?? '').trim()
  const url = parseUrl((env.TRACERADAR_API_URL ?? '').trim() || DEFAULT_API_URL)

  // Непонятное значение READ_ONLY считаем включённым: опечатка не должна открывать запись.
  const readOnly = !isOff(env.TRACERADAR_READ_ONLY ?? '')
  const skipConfirm = isOn(env.TRACERADAR_SKIP_CONFIRM ?? '')

  const wanted = (env.TRACERADAR_TOOLSETS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
  const known = wanted.filter((s): s is Toolset => (TOOLSETS as readonly string[]).includes(s))
  const unknownCount = wanted.filter((s) => s !== 'all').length - known.length
  if (unknownCount > 0) {
    warnings.push(`В TRACERADAR_TOOLSETS есть неизвестные группы (${unknownCount}). Доступны: ${TOOLSETS.join(', ')}.`)
  }
  const toolsets = new Set<Toolset>(wanted.length === 0 || wanted.includes('all') ? TOOLSETS : known)

  return {
    apiKey,
    apiUrl: url ?? '',
    readOnly,
    skipConfirm,
    toolsets,
    problem: keyProblem(apiKey) ?? (url === null ? URL_PROBLEM : null),
    warnings,
  }
}

const URL_PROBLEM =
  'TRACERADAR_API_URL не подходит: нужен адрес https:// без логина, пароля и параметров (http:// — только для localhost). ' +
  `Обычно переменную задавать не нужно, по умолчанию ${DEFAULT_API_URL}.`

function keyProblem(key: string): string | null {
  const how =
    'Создайте ключ в кабинете traceradar.ru (раздел «API» нужного проекта), задайте его в переменной ' +
    'TRACERADAR_API_KEY в настройках MCP-клиента и перезапустите клиент.'
  if (key === '') return `Не задан ключ API. ${how}`
  if (key.startsWith('${')) {
    return `В TRACERADAR_API_KEY вместо ключа осталась неподставленная переменная: у MCP-клиента её нет в окружении. ${how}`
  }
  if (!/^traceradar_[\x21-\x7e]+$/.test(key)) {
    return `Значение TRACERADAR_API_KEY не похоже на ключ: он начинается с traceradar_ и не содержит пробелов. ${how}`
  }
  return null
}

function parseUrl(raw: string): string | null {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return null
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1'
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null
  if (u.username || u.password || u.search || u.hash) return null
  return (u.origin + u.pathname).replace(/\/+$/, '')
}
