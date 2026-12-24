import { z } from 'zod'
import type { Json, Reader } from '../client.js'
import { ToolError } from '../errors.js'
import {
  checkVersion,
  dateTime,
  defined,
  diff,
  expectedVersion,
  id,
  localPage,
  peek,
  readTool,
  requireChanges,
  slicePage,
  writeTool,
} from '../tool.js'

const page = { page: id('ID страницы статуса (status_pages_list)') }
const report = { ...page, report: id('ID сообщения (status_reports_list)') }
const manage = ['status_pages.read', 'status_pages.manage']

const KINDS = ['incident', 'maintenance'] as const
const STATUSES = ['investigating', 'identified', 'monitoring', 'resolved', 'scheduled', 'in_progress', 'completed'] as const
const status = z
  .enum(STATUSES)
  .describe(
    'Сбой: investigating — выясняем, identified — причина найдена, monitoring — наблюдаем, resolved — решён. Работы: scheduled — запланированы, in_progress — идут, completed — завершены',
  )
const body = z.string().min(1).max(10000).describe('Текст записи для посетителей (Markdown), до 10 000 символов')
const title = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[^\r\n]*$/)
  .describe('Заголовок одной строкой, до 200 символов')
const services = z
  .array(
    z.strictObject({
      server_id: id('ID сервера проекта, не DNS'),
      status: z
        .enum(['downtime', 'degraded', 'resolved', 'not_affected'])
        .optional()
        .describe('Состояние сервера: для сбоя обязательно, у работ не нужно'),
    }),
  )
  .max(100)
const notify = z.boolean().optional().describe('Разослать письмо подписчикам страницы; по умолчанию true')

interface Report extends Json {
  kind: (typeof KINDS)[number]
  version: number
  services: { server_id: string; status: string }[]
}

const getReport = (api: Reader, params: { page: string; report: string }) =>
  api.get<Report>('/status-pages/{page}/reports/{report}', { params })

const brief = (r: Json) => ({ kind: r.kind, title: r.title, status: r.status, starts_at: r.starts_at, ends_at: r.ends_at })
const mail = (notify: boolean | undefined) =>
  notify === false ? 'Письма подписчикам не уйдут.' : 'Подписчики страницы получат письмо (если подписка включена). Без письма — notify: false.'

function checkServices(kind: string, list: { status?: string | undefined }[] | undefined): void {
  if (kind === 'incident' && list?.some((s) => !s.status)) {
    throw new ToolError('У сообщения о сбое нужно указать status каждого сервера в services.')
  }
}

export const statusPageTools = [
  readTool({
    name: 'status_pages_list',
    title: 'Список страниц статуса',
    description: 'Страницы статуса проекта: адрес, опубликована ли, настройки. Вызывайте, чтобы узнать ID страницы.',
    toolset: 'status_pages',
    scopes: ['status_pages.read'],
    input: {},
    run: async (_, api) => ({ data: await api.get('/status-pages') }),
  }),

  readTool({
    name: 'status_page_get',
    title: 'Получить страницу статуса',
    description: 'Страница статуса с группами и серверами на ней. Вызывайте, чтобы узнать, какие серверы видят посетители.',
    toolset: 'status_pages',
    scopes: ['status_pages.read'],
    input: page,
    run: async (params, api) => ({ data: await api.get('/status-pages/{page}', { params }) }),
  }),

  writeTool({
    name: 'status_page_set_published',
    title: 'Опубликовать или скрыть страницу',
    description: 'Публикует страницу статуса или скрывает её от посетителей.',
    toolset: 'status_pages',
    scopes: ['status_pages.manage'],
    idempotent: true,
    destructive: true,
    openWorld: true,
    input: { ...page, published: z.boolean().describe('true — опубликовать, false — скрыть') },
    plan: async ({ page, published }, api) => {
      const cur = await peek(() => api.get<{ page: Json }>('/status-pages/{page}', { params: { page } }))
      return {
        summary: published ? 'Страница статуса станет видна всем по публичной ссылке.' : 'Страница статуса будет скрыта: посетители увидят «не найдено».',
        preview: {
          page: cur ? { name: cur.page.name, public_url: cur.page.public_url, published: cur.page.published } : { id: page },
        },
        execute: (w) => w.send('PUT', '/status-pages/{page}/published', { params: { page }, body: { published } }),
      }
    },
  }),

  readTool({
    name: 'status_reports_list',
    title: 'Список сообщений',
    description: 'Сообщения страницы статуса одного вида: о сбоях или о плановых работах, новые сверху.',
    toolset: 'status_pages',
    scopes: ['status_pages.read'],
    more: 'Листайте через offset и limit или возьмите одно сообщение: status_report_get.',
    input: {
      ...page,
      kind: z.enum(KINDS).describe('incident — сбои, maintenance — плановые работы'),
      ...localPage(20, 200),
    },
    run: async ({ page, kind, ...rest }, api) => {
      const { items } = await api.get<{ items: Json[] }>('/status-pages/{page}/reports', { params: { page }, query: { kind } })
      return { data: slicePage(items, rest, 20) }
    },
  }),

  readTool({
    name: 'status_report_get',
    title: 'Получить сообщение',
    description: 'Одно сообщение страницы статуса с затронутыми серверами и ходом работ.',
    toolset: 'status_pages',
    scopes: ['status_pages.read'],
    input: report,
    run: async (params, api) => ({ data: await getReport(api, params) }),
  }),

  writeTool({
    name: 'status_report_create',
    title: 'Создать сообщение',
    description:
      'Публикует на странице статуса сообщение о сбое или плановых работах. Его сразу видят посетители, подписчикам уходит письмо. Для работ обязательны starts_at и ends_at.',
    toolset: 'status_pages',
    scopes: ['status_pages.manage'],
    idempotent: false,
    destructive: false,
    openWorld: true,
    input: {
      ...page,
      kind: z.enum(KINDS).describe('incident — сбой, maintenance — плановые работы'),
      title,
      status,
      body,
      starts_at: dateTime().optional().describe('Начало (ISO 8601). Сбой — по умолчанию сейчас; работы — обязательно'),
      ends_at: dateTime().optional().describe('Работы — конец, до 31 дня от начала, обязательно. Сбой — только если создаётся решённым'),
      services: services.optional().describe('Затронутые серверы'),
      notify,
    },
    plan: async ({ page, ...args }) => {
      if (args.kind === 'maintenance' && !(args.starts_at && args.ends_at)) {
        throw new ToolError('Для плановых работ нужны starts_at и ends_at.')
      }
      checkServices(args.kind, args.services)
      const body = defined(args)
      return {
        summary: 'На странице статуса появится сообщение, его увидят все посетители.',
        warnings: [mail(args.notify)],
        preview: { page, ...body },
        execute: (w) => w.send('POST', '/status-pages/{page}/reports', { params: { page }, body }),
      }
    },
  }),

  writeTool({
    name: 'status_report_update',
    title: 'Изменить сообщение',
    description:
      'Меняет заголовок, время или затронутые серверы сообщения. Передавайте только то, что меняется. Статус и текст меняет status_report_add_update.',
    toolset: 'status_pages',
    scopes: manage,
    idempotent: true,
    destructive: true,
    openWorld: true,
    input: {
      ...report,
      title: title.optional(),
      starts_at: dateTime().optional().describe('Начало (ISO 8601)'),
      ends_at: dateTime().optional().describe('Работы — конец; у сбоя не учитывается'),
      services: services.optional().describe('Затронутые серверы: список заменяется целиком, [] — убрать все'),
      ...expectedVersion,
    },
    plan: async ({ page, report, expected_version, ...args }, api) => {
      const changes = defined(args)
      requireChanges(changes)
      const cur = await getReport(api, { page, report })
      checkVersion(cur.version, expected_version)
      checkServices(cur.kind, args.services)
      const before = defined({
        title: cur.title,
        starts_at: cur.starts_at ?? undefined,
        ends_at: cur.ends_at ?? undefined,
        // У работ состояние всегда maintenance, в запросе его нет
        services: cur.services.map(({ server_id, status }) => (cur.kind === 'maintenance' ? { server_id } : { server_id, status })),
      })
      const next = { ...before, ...changes }
      return {
        summary: 'Сообщение на странице статуса будет изменено.',
        preview: { report: brief(cur), changes: diff(before, next) },
        version: cur.version,
        execute: (w) =>
          w.send('PUT', '/status-pages/{page}/reports/{report}', {
            params: { page, report },
            body: { ...next, version: cur.version },
          }),
      }
    },
  }),

  writeTool({
    name: 'status_report_add_update',
    title: 'Добавить обновление',
    description:
      'Добавляет запись в ход работ и меняет статус сообщения: например, «причина найдена» или «решено». Подписчикам уходит письмо. Статус должен подходить виду сообщения.',
    toolset: 'status_pages',
    scopes: ['status_pages.manage'],
    idempotent: false,
    destructive: false,
    openWorld: true,
    input: { ...report, status, body, notify },
    plan: async ({ page, report, ...args }, api) => {
      const cur = await peek(() => getReport(api, { page, report }))
      const body = defined(args)
      return {
        summary: 'К сообщению на странице статуса добавится запись, статус сообщения сменится.',
        warnings: [mail(args.notify)],
        preview: { report: cur ? brief(cur) : { id: report }, ...body },
        execute: (w) => w.send('POST', '/status-pages/{page}/reports/{report}/updates', { params: { page, report }, body }),
      }
    },
  }),

  writeTool({
    name: 'status_report_delete',
    title: 'Удалить сообщение',
    description: 'Удаляет сообщение со страницы статуса вместе с ходом работ. Необратимо. Если сбой закончился — не удаляйте, а добавьте обновление со статусом resolved.',
    toolset: 'status_pages',
    scopes: ['status_pages.manage'],
    kind: 'delete',
    idempotent: true,
    destructive: true,
    openWorld: true,
    input: report,
    plan: async (args, api) => {
      const params = { page: args.page, report: args.report }
      const cur = await peek(() => getReport(api, params))
      return {
        summary: 'Сообщение будет удалено со страницы статуса.',
        warnings: ['Удаление необратимо: пропадёт и весь ход работ.'],
        preview: { report: cur ? brief(cur) : { id: params.report } },
        execute: (w) => w.send('DELETE', '/status-pages/{page}/reports/{report}', { params }),
      }
    },
  }),
]
