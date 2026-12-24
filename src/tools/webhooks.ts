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
  localPage,
  peek,
  readTool,
  requireChanges,
  slicePage,
  writeTool,
} from '../tool.js'

const webhook = { webhook: id('ID вебхука (webhooks_list)') }

const name = z.string().min(1).max(80).describe('Название, 1–80 символов')
const url = z
  .string()
  .max(2048)
  .regex(/^https?:\/\//i)
  .describe('Публичный адрес http:// или https://, без логина и пароля')
const events = z
  .array(z.enum(['outage.opened', 'outage.resolved', 'degradation.opened', 'degradation.resolved']))
  .min(1)
  .max(10)
  .describe('События: начало и конец сбоя (outage) и деградации (degradation)')
const retry = z.strictObject({
  count: intIn(2, 10).describe('Повторов после первой попытки'),
  interval_sec: intIn(60, 86400).multipleOf(60).describe('Пауза перед первым повтором, секунд, кратно 60'),
  growing: z.boolean().describe('true — каждая пауза в 5 раз дольше прежней (до 12 часов), false — равные паузы'),
})
// Как по умолчанию в кабинете
const DEFAULT_RETRY = { count: 6, interval_sec: 60, growing: true }

interface Webhook extends Json {
  id: string
  version: number
  retry: z.infer<typeof retry>
}

// Отдельного адреса для одного вебхука в API нет
async function getWebhook(api: Reader, webhook: string): Promise<Webhook> {
  const { webhooks } = await api.get<{ webhooks: Webhook[] }>('/webhooks')
  const found = webhooks.find((w) => w.id === webhook.toLowerCase())
  if (!found) throw new ToolError('Такого вебхука нет в проекте. Список — webhooks_list.')
  return found
}

const brief = (w: Json) => ({ name: w.name, url: w.url, events: w.events, enabled: w.enabled })

export const webhookTools = [
  readTool({
    name: 'webhooks_list',
    title: 'Список вебхуков',
    description:
      'Вебхуки проекта: адреса, события, состояние последней доставки, лимиты. Вызывайте, чтобы узнать ID или проверить, доходят ли события. Секрет подписи не показывается.',
    toolset: 'webhooks',
    scopes: ['webhooks.read'],
    input: {},
    run: async (_, api) => ({ data: await api.get('/webhooks') }),
  }),

  writeTool({
    name: 'webhook_create',
    title: 'Добавить вебхук',
    description:
      'Добавляет адрес, на который Трейс Радар будет отправлять события об инцидентах. Секрет для проверки подписи пользователь берёт в кабинете.',
    toolset: 'webhooks',
    scopes: ['webhooks.manage'],
    idempotent: false,
    destructive: false,
    openWorld: true,
    input: {
      name,
      url,
      events,
      enabled: z.boolean().optional().describe('Включён, по умолчанию true'),
      retry: retry.optional().describe('Повторы, если адрес не ответил; по умолчанию 6 с растущей паузой от минуты'),
    },
    plan: async ({ enabled = true, retry = DEFAULT_RETRY, ...args }) => {
      const body = { ...args, enabled, retry }
      return {
        summary: 'Будет добавлен вебхук.',
        warnings: ['На этот адрес будут уходить данные об инцидентах: названия серверов, адреса проверок, причины.'],
        preview: body,
        execute: (w) => w.send('POST', '/webhooks', { body }),
      }
    },
  }),

  writeTool({
    name: 'webhook_update',
    title: 'Изменить вебхук',
    description: 'Меняет название, адрес, события, повторы или включает и выключает вебхук. Передавайте только то, что меняется.',
    toolset: 'webhooks',
    scopes: ['webhooks.read', 'webhooks.manage'],
    idempotent: true,
    destructive: true,
    openWorld: true,
    input: {
      ...webhook,
      name: name.optional(),
      url: url.optional(),
      events: events.optional(),
      enabled: z.boolean().optional().describe('true — включить (сбрасывает автоотключение), false — выключить'),
      retry: retry.partial().optional().describe('Повторы: меняются только переданные поля'),
      ...expectedVersion,
    },
    plan: async ({ webhook, expected_version, retry, ...args }, api) => {
      const changes = defined({ ...args, retry })
      requireChanges(changes)
      const cur = await getWebhook(api, webhook)
      checkVersion(cur.version, expected_version)
      const { count, interval_sec, growing } = cur.retry
      const before = { ...brief(cur), retry: { count, interval_sec, growing } }
      const next = { ...before, ...defined(args), retry: { ...before.retry, ...defined(retry ?? {}) } }
      return {
        summary: 'Вебхук будет изменён.',
        warnings: args.url ? ['На новый адрес будут уходить данные об инцидентах.'] : [],
        preview: { webhook: brief(cur), changes: diff(before, next) },
        version: cur.version,
        execute: (w) => w.send('PUT', '/webhooks/{webhook}', { params: { webhook }, body: { ...next, version: cur.version } }),
      }
    },
  }),

  writeTool({
    name: 'webhook_delete',
    title: 'Удалить вебхук',
    description: 'Удаляет вебхук вместе с журналом доставок. Необратимо. Чтобы остановить на время — webhook_update с enabled: false.',
    toolset: 'webhooks',
    scopes: ['webhooks.manage'],
    kind: 'delete',
    idempotent: true,
    destructive: true,
    input: webhook,
    plan: async ({ webhook }, api) => {
      const cur = await peek(() => getWebhook(api, webhook))
      return {
        summary: 'Вебхук будет удалён.',
        warnings: ['Удаление необратимо: пропадут журнал доставок и секрет, ждущие доставки не уйдут.'],
        preview: { webhook: cur ? brief(cur) : { id: webhook } },
        execute: (w) => w.send('DELETE', '/webhooks/{webhook}', { params: { webhook } }),
      }
    },
  }),

  readTool({
    name: 'webhook_deliveries',
    title: 'Журнал доставок',
    description: 'Последние 50 доставок вебхука: статус, попытки, код ответа, ошибка, тело. Вызывайте, если события не доходят до получателя.',
    toolset: 'webhooks',
    scopes: ['webhooks.read'],
    openWorld: true,
    more: 'Листайте через offset и limit или уберите тела: payload: false.',
    input: {
      ...webhook,
      status: z.enum(['pending', 'sent', 'failed']).optional().describe('Только с этим статусом'),
      payload: z.boolean().optional().describe('Показать тело отправленного запроса, по умолчанию нет'),
      ...localPage(20, 50),
    },
    run: async ({ webhook, status, payload: withPayload, ...page }, api) => {
      const { items } = await api.get<{ items: Json[] }>('/webhooks/{webhook}/deliveries', { params: { webhook } })
      const found = items.filter((d) => !status || d.status === status)
      return { data: slicePage(withPayload ? found : found.map(({ payload: _, ...d }) => d), page, 20) }
    },
  }),

  writeTool({
    name: 'webhook_delivery_retry',
    title: 'Повторить доставку',
    description: 'Отправляет завершённую доставку вебхука ещё раз с тем же телом и id.',
    toolset: 'webhooks',
    scopes: ['webhooks.manage'],
    idempotent: false,
    destructive: false,
    openWorld: true,
    input: { ...webhook, delivery: id('ID доставки (webhook_deliveries)') },
    plan: async ({ webhook, delivery }) => ({
      summary: 'Событие будет отправлено на адрес вебхука ещё раз.',
      preview: { webhook, delivery },
      execute: (w) => w.send('POST', '/webhooks/{webhook}/deliveries/{delivery}/retry', { params: { webhook, delivery } }),
    }),
  }),
]
