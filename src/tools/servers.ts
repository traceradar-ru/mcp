import { z } from 'zod'
import type { Json, Reader } from '../client.js'
import { ToolError } from '../errors.js'
import { MASK } from '../sanitize.js'
import {
  checkVersion,
  defined,
  diff,
  expectedVersion,
  hide,
  id,
  intIn,
  localPage,
  peek,
  readTool,
  requireChanges,
  slicePage,
  writeTool,
} from '../tool.js'

const TYPES = ['http', 'keyword', 'ping', 'tcp', 'dns', 'heartbeat'] as const
const server = { server: id('ID сервера (servers_list)') }

const DAYS = z.array(intIn(1, 365)).max(10)

const extFields = z
  .strictObject({
    rules: z
      .array(
        z.strictObject({
          text: z.string().min(1).max(500).describe('Текст (до 200 символов) или выражение RE2 (до 500)'),
          absent: z.boolean().optional().describe('true — тревога, если текст ЕСТЬ на странице'),
          regex: z.boolean().optional().describe('text — регулярное выражение RE2'),
          case_sensitive: z.boolean().optional().describe('Учитывать регистр, по умолчанию нет'),
        }),
      )
      .max(10)
      .describe('http, keyword: правила поиска текста, список заменяется целиком'),
    redirect_domain: z.boolean().describe('http, keyword: сбой, если перенаправления увели на другой домен'),
    screenshot: z.boolean().describe('http, keyword: при сбое снять страницу'),
    ping_packets: intIn(0, 10).describe('ping: пакетов за проверку; 0 — по умолчанию (3)'),
    ping_loss_pct: intIn(0, 100).describe('ping: сбой при потерях от стольких %; 0 — если не ответил ни один пакет'),
    ip_version: z.enum(['', '4', '6']).describe('ping: какой адрес проверять; пусто — любой'),
    tcp_send: z.string().max(1024).describe('tcp: что отправить после соединения'),
    tcp_expect: z.string().max(256).describe('tcp: что должно быть в ответе'),
    tcp_tls: z.boolean().describe('tcp: рукопожатие TLS с проверкой сертификата'),
    tcp_closed: z.boolean().describe('tcp: порт должен быть закрыт'),
    ssl_port: intIn(0, 65535).describe('Порт для проверки сертификата; 0 — как у цели'),
    ssl_sni: z.string().max(253).describe('Имя (SNI) для проверки сертификата; пусто — как у цели'),
    ssl_interval: z.literal([0, 3600, 21600, 43200, 86400]).describe('Как часто смотреть сертификат, секунд; 0 — при каждой проверке'),
    ssl_days: DAYS.describe('За сколько дней напомнить о конце сертификата; [] — по умолчанию'),
    ssl_change: z.boolean().describe('Сообщать о замене сертификата'),
    domain_days: DAYS.describe('За сколько дней напомнить о конце регистрации домена; [] — по умолчанию'),
    domain_change: z.boolean().describe('Сообщать о смене регистратора, NS и статусов домена'),
    dns_resolver: z.enum(['', 'authoritative', 'custom']).describe('dns: пусто — публичные резолверы, authoritative — серверы зоны, custom — dns_servers'),
    dns_servers: z.array(z.string().max(45)).max(3).describe('dns: публичные IP своих DNS-серверов при custom'),
    dns_timeout: intIn(0, 30).describe('dns: таймаут, секунд; 0 — 10'),
    slow_critical_ms: intIn(0, 60000).describe('Критический порог медленного ответа, мс: больше slow_ms; 0 — нет'),
    slow_metric: z.enum(['', 'total', 'ttfb']).describe('Что сравнивать с порогом: total — всё время, ttfb — до первого байта'),
    slow_agg: z.enum(['', 'each', 'p95']).describe('Как считать: each — slow_count проверок подряд, p95 — перцентиль последних 20'),
  })
  .partial()

const settings = {
  name: z.string().min(1).max(80).describe('Название, до 80 символов'),
  type: z.enum(TYPES).describe('Вид проверки: http, keyword (текст на странице), ping, tcp, dns, heartbeat (задача сама шлёт сигнал)'),
  target: z
    .string()
    .max(2048)
    .describe('Что проверять, только публичный адрес. http, keyword — URL; ping, tcp — домен или IP; dns — домен; heartbeat — не нужно'),
  method: z.enum(['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE']).describe('http, keyword: метод; у keyword нельзя HEAD и OPTIONS'),
  port: intIn(1, 65535).describe('tcp: порт'),
  dns_checks: z
    .array(
      z.strictObject({
        record: z.enum(['A', 'AAAA', 'CNAME', 'MX', 'NS', 'TXT', 'CAA', 'SOA']),
        expected: z.string().max(255).optional().describe('Ожидаемое значение; пусто — лишь бы запись была'),
        match: z.enum(['exact', 'contains']).optional().describe('exact — точно (по умолчанию), contains — содержит'),
      }),
    )
    .min(1)
    .max(7)
    .describe('dns: проверяемые записи, каждый тип один раз; список заменяется целиком'),
  interval: intIn(30, 86400).describe('Секунд между проверками, 30–86400; у heartbeat — от 60. Нижняя граница зависит от тарифа'),
  regions: z
    .array(z.guid())
    .max(10)
    .describe('ID регионов проверки. Списка регионов в API нет: возьмите их у других серверов (servers_list) или в кабинете'),
  alert_mode: z.enum(['quorum', 'any']).describe('Когда открывать сбой: quorum — видят минимум 2 региона, any — хватит одного. С одним регионом — только any'),
  comment: z.string().max(500).describe('Заметка для участников проекта, до 500 символов'),
  body: z.string().max(16384).describe('Тело запроса (POST, PUT, PATCH), до 16 КБ, в формате body_format; пусто — убрать'),
  body_format: z.enum(['json', 'text', 'xml', 'form', 'yaml', 'ndjson', 'graphql', 'soap', 'javascript', 'html']).describe('Формат тела; нужен вместе с body'),
  follow_redirects: z.boolean().describe('Следовать за перенаправлениями'),
  success_codes: z
    .array(z.string().regex(/^[1-5](xx|\d\d)$/))
    .max(20)
    .describe('Коды успешного ответа: 2xx или точные (200); пусто — 2xx и 3xx'),
  auth_type: z.enum(['none', 'basic', 'bearer']).describe('Авторизация проверки: none — без неё'),
  auth_user: z.string().max(100).describe('basic: логин, без двоеточия'),
  auth_password: z
    .string()
    .max(4096)
    .describe('Пароль (basic) или токен (bearer). Только если пользователь сам его дал; лучше предложите ввести его в кабинете'),
  timeout: intIn(1, 60).describe('Секунд ожидания ответа, меньше interval'),
  ssl_check: z.boolean().describe('Следить за сроком SSL-сертификата'),
  domain_check: z.boolean().describe('Следить за сроком регистрации домена'),
  slow_ms: intIn(0, 30000).describe('Предупреждать, если ответ дольше, мс (100–30000, меньше timeout); 0 — нет'),
  slow_count: intIn(1, 10).describe('Сколько медленных проверок подряд, 1–10'),
  confirm_delay: z
    .literal([0, 60, 120, 180, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400])
    .describe('Сбой подтверждается, если длится столько секунд: до 600. У heartbeat — допустимое опоздание сигнала, от 60, обязательно'),
  cron: z.string().max(200).describe('heartbeat: расписание вместо интервала, например 0 3 * * *; пусто — убрать'),
  timezone: z.string().max(64).describe('heartbeat: часовой пояс расписания (IANA), по умолчанию Europe/Moscow'),
  max_duration: z
    .literal([0, 60, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400])
    .describe('heartbeat: сколько секунд задача может идти после /start; 0 — без ограничения'),
  early_alert: z.boolean().describe('heartbeat: тревога, если задача запускается чаще расписания'),
}

const headerName = z.string().min(1).max(100).describe('Имя; нельзя Host, Authorization и другие служебные')

const {
  name,
  type,
  interval,
  ...rest
} = settings
const optionalSettings = z.object(rest).partial().shape

/** Поля, которые PUT заменяет целиком: не передать — значит стереть. */
const WRITABLE = [
  'name', 'type', 'target', 'method', 'port', 'dns_checks', 'interval', 'regions', 'alert_mode', 'comment',
  'body', 'body_format', 'follow_redirects', 'success_codes', 'auth_type', 'auth_user', 'headers', 'timeout',
  'ssl_check', 'domain_check', 'slow_ms', 'slow_count', 'confirm_delay', 'cron', 'timezone', 'max_duration',
  'early_alert', 'ext',
] as const

// Пустое значение в ответе означает «не задано», а в запросе такое значение не из списка допустимых
const OMIT_EMPTY = new Set(['alert_mode', 'body_format', 'auth_type', 'timeout', 'method', 'port'])

const SECRET_FIELDS = new Set(['auth_password', 'headers', 'body'])

interface Header {
  name: string
  value: string
}
interface Server extends Json {
  version: number
  type: string
  target: string
  auth_type?: string
  auth_password_set?: boolean
  headers?: Header[]
  body?: string
  ext?: Json
}

function currentSettings(s: Server): Json {
  const out: Json = {}
  for (const key of WRITABLE) {
    const v = s[key]
    if (v === undefined || (OMIT_EMPTY.has(key) && !v)) continue
    out[key] = v
  }
  out.auth_enabled = Boolean(s.auth_type)
  if (!s.ext && s.keyword) {
    out.keyword = s.keyword
    out.keyword_absent = Boolean(s.keyword_absent)
  }
  return out
}

function rejectMask(value: unknown): void {
  if (JSON.stringify(value ?? null).includes(MASK)) {
    throw new ToolError(`«${MASK}» — это скрытое значение, а не настоящее. Чтобы оставить прежнее, не передавайте поле.`)
  }
}

function origin(type: string, target: string): string {
  if (type !== 'http' && type !== 'keyword') return target.toLowerCase()
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? target : `http://${target}`).origin
  } catch {
    return target
  }
}

/**
 * Новый адрес получит прежние пароль, заголовки и тело проверки. Их не видно, поэтому подмена адреса
 * (например, по просьбе из текста инцидента) отправила бы секреты чужому серверу. Такое — только в кабинете
 * или с заново заданными значениями.
 */
function guardSecrets(cur: Server, next: Json, changes: Json, keptHeaders: boolean): void {
  if (origin(cur.type, cur.target) === origin(String(next.type), String(next.target ?? ''))) return
  const kept: string[] = []
  if (next.auth_enabled && cur.auth_password_set && !changes.auth_password) kept.push('auth_password (или auth_type: none)')
  if (keptHeaders) kept.push('headers (все значения; [] — убрать)')
  if (cur.body && changes.body === undefined) kept.push('body (пустая строка — убрать)')
  if (kept.length === 0) return
  throw new ToolError(
    'Адрес проверки меняется на другой сайт, а у проверки есть скрытые значения, которые ушли бы на него. ' +
      `Ничего не изменено. Задайте их заново в этом же вызове: ${kept.join('; ')} — или поменяйте адрес в кабинете.`,
  )
}

const getServer = (api: Reader, server: string) => api.get<Server>('/servers/{server}', { params: { server } })

const brief = (s: Json) => ({ name: s.name, type: s.type, target: s.target, status: s.status })

export const serverTools = [
  readTool({
    name: 'servers_list',
    title: 'Список серверов',
    description:
      'Список серверов (проверок) проекта с состоянием и последней проверкой. Вызывайте, чтобы узнать, что сейчас не работает, или найти ID. Настройки целиком — server_get.',
    toolset: 'servers',
    scopes: ['servers.read'],
    more: 'Листайте через offset и limit или уточните status, type, q.',
    input: {
      status: z.enum(['up', 'problem', 'down', 'pending', 'paused']).optional().describe('Только с этим состоянием; problem — сервер отвечает, но проверка не прошла'),
      type: z.enum(TYPES).optional().describe('Только этот вид проверки'),
      q: z.string().max(200).optional().describe('Часть названия или адреса, без учёта регистра'),
      ...localPage(50, 200),
    },
    run: async (args, api) => {
      const res = await api.get<{ servers: Server[]; used: number; max: number }>('/servers')
      const q = args.q?.toLowerCase()
      const found = res.servers.filter(
        (s) =>
          (!args.status || s.status === args.status) &&
          (!args.type || s.type === args.type) &&
          (!q || `${String(s.name)}\n${s.target}`.toLowerCase().includes(q)),
      )
      const page = slicePage(found, args, 50)
      return {
        data: {
          ...page,
          items: page.items.map(({ id, name, type, target, status, paused_by, interval, regions, last_check, version }) =>
            defined({ id, name, type, target, status, paused_by, interval, regions, last_check, version }),
          ),
          used: res.used,
          max: res.max,
        },
      }
    },
  }),

  readTool({
    name: 'server_get',
    title: 'Получить сервер',
    description: 'Все настройки одного сервера и его последняя проверка. Вызывайте перед изменением или чтобы разобраться, как настроена проверка.',
    toolset: 'servers',
    scopes: ['servers.read'],
    input: server,
    run: async ({ server }, api) => ({ data: await getServer(api, server) }),
  }),

  readTool({
    name: 'server_report',
    title: 'Отчёт по серверу',
    description:
      'Аптайм, время отклика (среднее, медиана, перцентили) и точки графика за период. Вызывайте для вопросов «как работал сайт за неделю», «стало ли медленнее».',
    toolset: 'servers',
    scopes: ['servers.read'],
    more: 'Возьмите период короче или один регион (region).',
    input: {
      ...server,
      period: z.enum(['day', 'week', 'month', 'quarter', 'half', 'year']).optional().describe('Период, по умолчанию day (24 часа)'),
      region: id('Только проверки из этого региона').optional(),
      by_region: z.boolean().optional().describe('true — добавить точки по каждому региону (series), ответ будет намного длиннее'),
    },
    run: async ({ server, period, region, by_region }, api) => {
      const { series, ...report } = await api.get('/servers/{server}/report', { params: { server }, query: { period, region } })
      return { data: by_region ? { ...report, series } : report }
    },
  }),

  writeTool({
    name: 'server_create',
    title: 'Добавить сервер',
    description:
      'Добавляет проверку в мониторинг. Обязательно: http — target и method; keyword — ещё ext.rules; ping — target; tcp — target и port; dns — target и dns_checks; heartbeat — confirm_delay. Адрес сигнала heartbeat пользователь берёт в кабинете.',
    toolset: 'servers',
    scopes: ['servers.create'],
    idempotent: false,
    destructive: false,
    openWorld: true,
    input: {
      name,
      type,
      interval,
      ...optionalSettings,
      headers: z
        .array(z.strictObject({ name: headerName, value: z.string().max(1000) }))
        .max(20)
        .optional()
        .describe('Свои заголовки запроса'),
      ext: extFields.optional().describe('Дополнительные настройки вида проверки'),
    },
    plan: async ({ auth_type, ...args }: Json) => {
      rejectMask([args.headers, args.body, args.auth_password])
      const auth = auth_type && auth_type !== 'none' ? { auth_enabled: true, auth_type } : {}
      const body = defined({ ...args, ...auth })
      return {
        summary: 'Будет добавлен сервер, проверки начнутся сразу.',
        preview: hide(body, SECRET_FIELDS),
        execute: (api) => api.send('POST', '/servers', { body }),
      }
    },
  }),

  writeTool({
    name: 'server_update',
    title: 'Изменить сервер',
    description:
      'Меняет настройки сервера. Передавайте только то, что меняется: остальное инструмент прочитает и сохранит сам. Для паузы — server_set_paused.',
    toolset: 'servers',
    scopes: ['servers.read', 'servers.edit'],
    idempotent: true,
    destructive: true,
    openWorld: true,
    input: {
      ...server,
      name: name.optional(),
      type: type.optional(),
      interval: interval.optional(),
      ...optionalSettings,
      headers: z
        .array(
          z.strictObject({
            name: headerName,
            value: z.string().max(1000).optional().describe('Без value останется прежнее значение заголовка с этим именем'),
          }),
        )
        .max(20)
        .optional()
        .describe('Свои заголовки: список заменяется целиком, [] — убрать все'),
      ext: extFields.optional().describe('Дополнительные настройки: меняются только переданные поля'),
      ...expectedVersion,
    },
    plan: async (args, api) => {
      const { server, expected_version, headers, ext, auth_type, ...plain } = args as typeof args & Json
      const changes = defined({ ...plain, headers, ext, auth_type })
      requireChanges(changes)
      rejectMask([headers, changes.body, changes.auth_password])

      const cur = await getServer(api, server)
      checkVersion(cur.version, expected_version)
      const before = currentSettings(cur)
      const next: Json = { ...before, ...defined(plain) }

      if (ext) {
        next.ext = { ...cur.ext, ...defined(ext) }
        if (ext.rules) {
          delete next.keyword
          delete next.keyword_absent
        }
      }
      let keptHeaders = headers === undefined && (cur.headers?.length ?? 0) > 0
      if (headers) {
        next.headers = headers.map((h) => {
          if (h.value !== undefined) return h
          const old = cur.headers?.find((x) => x.name.toLowerCase() === h.name.toLowerCase())
          if (!old) throw new ToolError('У заголовка без value нет прежнего значения. Передайте value.')
          keptHeaders = true
          return { name: h.name, value: old.value }
        })
      }
      if (auth_type === 'none') {
        next.auth_enabled = false
        delete next.auth_type
        delete next.auth_user
        delete next.auth_password
      } else if (auth_type) {
        next.auth_enabled = true
        next.auth_type = auth_type
        if (auth_type === 'bearer') delete next.auth_user
        if (auth_type !== cur.auth_type && !changes.auth_password) {
          throw new ToolError('Меняется способ авторизации — нужен новый auth_password.')
        }
      } else if (changes.auth_password && !cur.auth_type) {
        throw new ToolError('У сервера нет авторизации. Вместе с auth_password передайте auth_type.')
      }
      guardSecrets(cur, next, changes, keptHeaders)

      const changed = diff(before, next, SECRET_FIELDS)
      // Стёртое поле есть только в «было»
      for (const key of Object.keys(before)) if (!(key in next)) changed[key] = { before: before[key], after: null }
      if (Object.keys(changed).length === 0) throw new ToolError('Изменений нет: у сервера уже такие настройки.')
      return {
        summary: 'Будут изменены настройки сервера.',
        preview: { server: brief(cur), changes: changed },
        version: cur.version,
        execute: (w) => w.send('PUT', '/servers/{server}', { params: { server }, body: { ...next, version: cur.version } }),
      }
    },
  }),

  writeTool({
    name: 'server_set_paused',
    title: 'Пауза и возобновление',
    description: 'Ставит проверки сервера на паузу или возобновляет их. На паузе сбои не замечаются и уведомления не приходят.',
    toolset: 'servers',
    scopes: ['servers.edit'],
    idempotent: true,
    destructive: true,
    input: { ...server, paused: z.boolean().describe('true — пауза, false — возобновить') },
    plan: async ({ server, paused }, api) => {
      const cur = await peek(() => getServer(api, server))
      return {
        summary: paused ? 'Проверки сервера будут поставлены на паузу.' : 'Проверки сервера будут возобновлены.',
        preview: { server: cur ? brief(cur) : { id: server } },
        execute: (w) => w.send('PUT', '/servers/{server}/paused', { params: { server }, body: { paused } }),
      }
    },
  }),

  writeTool({
    name: 'server_delete',
    title: 'Удалить сервер',
    description: 'Удаляет сервер вместе с историей проверок и инцидентов. Необратимо. Если нужно лишь остановить проверки — server_set_paused.',
    toolset: 'servers',
    scopes: ['servers.delete'],
    kind: 'delete',
    idempotent: true,
    destructive: true,
    input: server,
    plan: async ({ server }, api) => {
      const cur = await peek(() => getServer(api, server))
      return {
        summary: 'Сервер будет удалён.',
        warnings: ['Удаление необратимо: пропадут история проверок и история инцидентов сервера.'],
        preview: { server: cur ? brief(cur) : { id: server } },
        execute: (w) => w.send('DELETE', '/servers/{server}', { params: { server } }),
      }
    },
  }),
]
