import { z } from 'zod'
import type { Json, Reader } from '../client.js'
import { ToolError } from '../errors.js'
import {
  checkVersion,
  defined,
  diff,
  expectedVersion,
  id,
  intIn,
  peek,
  readTool,
  requireChanges,
  writeTool,
} from '../tool.js'

const number = { number: id('ID номера (calls_get)') }
const manage = ['calls.read', 'calls.manage']

const TIMEZONES = [
  'Europe/Kaliningrad', 'Europe/Moscow', 'Europe/Samara', 'Asia/Yekaterinburg', 'Asia/Omsk', 'Asia/Novosibirsk',
  'Asia/Krasnoyarsk', 'Asia/Irkutsk', 'Asia/Yakutsk', 'Asia/Vladivostok', 'Asia/Magadan', 'Asia/Kamchatka',
] as const

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const phone = z.string().min(5).max(32).describe('Российский телефон в любом виде: +7 900 123-45-67')
const user_id = id('ID участника проекта, которому звонить (есть в calls_get и activity_list)')
const days = z.array(intIn(1, 7)).min(1).max(7).describe('Дни недели: 1 — понедельник … 7 — воскресенье')
const from = time.describe('Начало окна, ЧЧ:ММ')
const to = time.describe('Конец окна, ЧЧ:ММ; равно from — круглосуточно, меньше from — через полночь')
const optional = {
  enabled: z.boolean().optional().describe('Номер включён'),
  timezone: z.enum(TIMEZONES).optional().describe('Часовой пояс окна, по умолчанию Europe/Moscow'),
  all_servers: z.boolean().optional().describe('Звонить при сбое любого сервера проекта'),
  server_ids: z.array(z.guid()).max(500).optional().describe('При all_servers: false — серверы, при сбое которых звонить'),
  delay_minutes: intIn(0, 60).optional().describe('Звонить, если сбой длится дольше стольких минут'),
}

const FIELDS = [
  'phone', 'user_id', 'enabled', 'days', 'from', 'to', 'timezone', 'all_servers', 'server_ids', 'delay_minutes',
] as const

interface CallNumber extends Json {
  id: string
  version: number
}
interface Calls extends Json {
  settings: { mode: string; attempts: number; off_hours: string; version: number }
  numbers: CallNumber[]
}

const getCalls = (api: Reader) => api.get<Calls>('/calls')

function findNumber(calls: Calls, number: string): CallNumber {
  const found = calls.numbers.find((n) => n.id === number.toLowerCase())
  if (!found) throw new ToolError('Такого номера нет среди доступных ключу. Список — calls_get.')
  return found
}

const brief = (n: Json) => ({ phone: n.phone, position: n.position, state: n.state, enabled: n.enabled })

export const callTools = [
  readTool({
    name: 'calls_get',
    title: 'Номера и настройки звонков',
    description: 'Номера, на которые робот звонит при сбоях, в порядке обзвона, их расписание и настройки звонков проекта.',
    toolset: 'calls',
    scopes: ['calls.read'],
    input: {},
    run: async (_, api) => ({ data: await getCalls(api) }),
  }),

  readTool({
    name: 'calls_log',
    title: 'Журнал звонков',
    description: 'Журнал звонков проекта, новые сверху: кому, по какому сбою, взяли ли трубку. Вызывайте для вопросов «дозвонились ли ночью».',
    toolset: 'calls',
    scopes: ['calls.read'],
    more: 'Листайте через page, уменьшите per_page.',
    input: {
      page: intIn(1, 100000).optional().describe('Страница, по умолчанию 1'),
      per_page: intIn(1, 100).optional().describe('Записей на странице, по умолчанию 20'),
    },
    run: async (query, api) => ({ data: await api.get('/calls/log', { query }) }),
  }),

  writeTool({
    name: 'calls_settings_update',
    title: 'Изменить настройки звонков',
    description: 'Меняет, кому звонить при сбое, число попыток и поведение вне окна номера. Передавайте только то, что меняется.',
    toolset: 'calls',
    scopes: manage,
    idempotent: true,
    destructive: true,
    input: {
      mode: z.enum(['chain', 'all']).optional().describe('Кому звонить: chain — по кругу, до первого ответа, all — всем сразу'),
      attempts: intIn(1, 10).optional().describe('Сколько раз пройти по цепочке номеров (chain) или звонить каждому, пока не ответит (all), 1–10'),
      off_hours: z.enum(['defer', 'skip']).optional().describe('Сбой вне окна номера: defer — позвонить в начале окна, skip — не звонить'),
      ...expectedVersion,
    },
    plan: async ({ mode, attempts, off_hours, expected_version }, api) => {
      const changes = defined({ mode, attempts, off_hours })
      requireChanges(changes)
      const { version, ...before } = (await getCalls(api)).settings
      checkVersion(version, expected_version)
      const next = { mode: before.mode, attempts: before.attempts, off_hours: before.off_hours, ...changes }
      return {
        summary: 'Настройки звонков проекта будут изменены.',
        preview: { changes: diff(before, next) },
        version,
        execute: (w) => w.send('PUT', '/calls/settings', { body: { ...next, version } }),
      }
    },
  }),

  writeTool({
    name: 'calls_order_set',
    title: 'Задать порядок обзвона',
    description: 'Задаёт порядок обзвона. Нужны ID всех номеров проекта: первый в списке — звоним первым.',
    toolset: 'calls',
    scopes: manage,
    idempotent: true,
    destructive: true,
    input: { ids: z.array(z.guid()).min(1).max(100).describe('ID всех номеров проекта в новом порядке, без повторов') },
    plan: async ({ ids }, api) => {
      const calls = await getCalls(api)
      const list = ids.map((n) => findNumber(calls, n))
      if (new Set(list).size !== calls.numbers.length || list.length !== calls.numbers.length) {
        throw new ToolError(`Нужны ID всех номеров проекта без повторов: сейчас их ${calls.numbers.length}. Список — calls_get.`)
      }
      return {
        summary: 'Порядок обзвона будет изменён.',
        preview: { before: calls.numbers.map((n) => n.phone), after: list.map((n) => n.phone) },
        execute: (w) => w.send('PUT', '/calls/order', { body: { ids } }),
      }
    },
  }),

  writeTool({
    name: 'call_number_create',
    title: 'Добавить номер',
    description:
      'Добавляет номер в конец цепочки обзвона. Звонки пойдут, только когда участник подтвердит номер кодом в кабинете. Нужны all_servers: true или server_ids.',
    toolset: 'calls',
    scopes: ['calls.manage'],
    idempotent: false,
    destructive: false,
    openWorld: true,
    input: { phone, user_id, days, from, to, ...optional, enabled: optional.enabled.describe('Номер включён, по умолчанию true') },
    plan: async ({ enabled = true, ...args }) => {
      if (!args.all_servers && !args.server_ids?.length) throw new ToolError('Укажите all_servers: true или хотя бы один server_ids.')
      const body = defined({ ...args, enabled })
      return {
        summary: 'Будет добавлен номер для звонков при сбоях. Участник получит уведомление и должен подтвердить номер в кабинете.',
        preview: body,
        execute: (w) => w.send('POST', '/calls/numbers', { body }),
      }
    },
  }),

  writeTool({
    name: 'call_number_update',
    title: 'Изменить номер',
    description: 'Меняет телефон, участника, расписание, серверы или задержку номера. Передавайте только то, что меняется.',
    toolset: 'calls',
    scopes: manage,
    idempotent: true,
    destructive: true,
    input: {
      ...number,
      phone: phone.optional(),
      user_id: user_id.optional(),
      days: days.optional(),
      from: from.optional(),
      to: to.optional(),
      ...optional,
      ...expectedVersion,
    },
    plan: async ({ number, expected_version, ...args }, api) => {
      const changes = defined(args)
      requireChanges(changes)
      const cur = findNumber(await getCalls(api), number)
      checkVersion(cur.version, expected_version)
      const before = Object.fromEntries(FIELDS.map((k) => [k, cur[k]]))
      const next = { ...before, ...changes }
      const reset = args.phone !== undefined || args.user_id !== undefined
      return {
        summary: 'Номер для звонков будет изменён.',
        warnings: reset ? ['Новый телефон или участник: пока номер не подтвердят кодом в кабинете, звонков на него не будет.'] : [],
        preview: { number: brief(cur), changes: diff(before, next) },
        version: cur.version,
        execute: (w) => w.send('PUT', '/calls/numbers/{number}', { params: { number }, body: { ...next, version: cur.version } }),
      }
    },
  }),

  writeTool({
    name: 'call_number_delete',
    title: 'Удалить номер',
    description: 'Удаляет номер из цепочки обзвона. Чтобы отключить на время — call_number_update с enabled: false.',
    toolset: 'calls',
    scopes: ['calls.manage'],
    kind: 'delete',
    idempotent: true,
    destructive: true,
    input: number,
    plan: async ({ number }, api) => {
      const cur = await peek(async () => findNumber(await getCalls(api), number))
      return {
        summary: 'Номер будет удалён, звонков на него больше не будет.',
        warnings: ['Удаление необратимо: чтобы вернуть номер, его придётся добавить и подтвердить заново.'],
        preview: { number: cur ? brief(cur) : { id: number } },
        execute: (w) => w.send('DELETE', '/calls/numbers/{number}', { params: { number } }),
      }
    },
  }),
]
