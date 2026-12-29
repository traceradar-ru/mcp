import { z } from 'zod'
import type { Json, Reader } from '../client.js'
import {
  checkVersion,
  expectedVersion,
  id,
  intIn,
  localPage,
  type Plan,
  peek,
  readTool,
  slicePage,
  writeTool,
} from '../tool.js'

const incident = { incident: id('ID инцидента (incidents_list)') }
const manage = ['incidents.read', 'incidents.manage']

interface Incident extends Json {
  version: number
  status: string
}
interface Card extends Json {
  incident: Incident
  events: Json[]
  diagnostics: (Json & { region: string; kind: string })[]
}

const getCard = (api: Reader, incident: string) => api.get<Card>('/incidents/{incident}', { params: { incident } })

const brief = (i: Json) => ({ server_name: i.server_name, kind: i.kind, status: i.status, cause: i.cause, started_at: i.started_at })

/** Изменение инцидента с версией: прочитать, сверить, показать, записать. */
async function change(
  api: Reader,
  args: { incident: string; expected_version?: number | undefined },
  what: {
    summary: string
    method: 'PUT' | 'POST'
    path: string
    body?: Json
    preview?: (cur: Incident) => Json
    warnings?: string[]
  },
): Promise<Plan> {
  const { incident: cur } = await getCard(api, args.incident)
  checkVersion(cur.version, args.expected_version)
  return {
    summary: what.summary,
    preview: { incident: brief(cur), ...what.preview?.(cur) },
    warnings: what.warnings ?? [],
    version: cur.version,
    execute: (w) =>
      w.send(what.method, what.path, { params: { incident: args.incident }, body: { ...what.body, version: cur.version } }),
  }
}

export const incidentTools = [
  readTool({
    name: 'incidents_list',
    title: 'Список инцидентов',
    description:
      'Инциденты проекта (сбои и деградации) с фильтрами, идущие сверху. Вызывайте для вопросов «что сейчас сломано» (status: open) и «что падало на неделе».',
    toolset: 'incidents',
    scopes: ['incidents.read'],
    openWorld: true,
    more: 'Листайте через page, уменьшите per_page или уточните фильтры.',
    input: {
      servers: z.array(z.guid()).min(1).max(100).optional().describe('Только эти серверы'),
      status: z
        .array(z.enum(['open', 'resolved', 'false']))
        .min(1)
        .optional()
        .describe('open — идёт, resolved — закрыт, false — ложное срабатывание; несколько — любое из них'),
      q: z.string().max(100).optional().describe('Часть названия сервера или причины'),
      kind: z.enum(['outage', 'degradation']).optional().describe('outage — сбой, degradation — медленная работа'),
      period: z.enum(['7d', '30d', '90d', 'all']).optional().describe('Период, по умолчанию 30d'),
      days: intIn(1, 3650).optional().describe('Свой срок в днях вместо period'),
      page: intIn(1, 10000).optional().describe('Страница, по умолчанию 1'),
      per_page: intIn(1, 100).optional().describe('Записей на странице, по умолчанию 20'),
    },
    run: async ({ servers, status, ...query }, api) => ({
      data: await api.get('/incidents', { query: { ...query, servers: servers?.join(','), status: status?.join(',') } }),
    }),
  }),

  readTool({
    name: 'incidents_summary',
    title: 'Сводка по инцидентам',
    description: 'Сводка за 30 дней: инциденты по дням, время устранения, простой и самые сбойные серверы. Вызывайте для общей картины и отчётов.',
    toolset: 'incidents',
    scopes: ['incidents.read'],
    input: { tz: z.string().max(64).optional().describe('Часовой пояс для границ дней (IANA), например Europe/Moscow; по умолчанию UTC') },
    run: async ({ tz }, api) => ({ data: await api.get('/incidents/summary', { query: { tz } }) }),
  }),

  readTool({
    name: 'incident_get',
    title: 'Получить инцидент',
    description:
      'Карточка инцидента: история событий, диагностика из регионов (ответ сайта, DNS, трассировка…), имена участников. Вызывайте, чтобы разобраться в причине. Есть запись screenshot с image: true — снимок отдаёт incident_screenshot.',
    toolset: 'incidents',
    scopes: ['incidents.read'],
    openWorld: true,
    more: 'Возьмите часть: include, diagnostics_kind, region, offset и limit (события).',
    input: {
      ...incident,
      include: z.enum(['all', 'events', 'diagnostics']).optional().describe('Что вернуть кроме самого инцидента, по умолчанию all'),
      diagnostics_kind: z
        .string()
        .regex(/^[a-z_]{1,40}$/)
        .optional()
        .describe('Только этот вид диагностики: response, search, timing, ssl, dns, whois, ports, ping, mtr, traceroute, signals…'),
      region: id('Диагностика только из этого региона').optional(),
      ...localPage(100, 200),
    },
    run: async ({ incident, include = 'all', diagnostics_kind, region, offset, limit }, api) => {
      // Аватары — картинки участников, модели не нужны
      const { events, diagnostics, avatars: _, ...rest } = await getCard(api, incident)
      const data: Json = { ...rest }
      if (include !== 'diagnostics') {
        const { items, ...page } = slicePage(events ?? [], { offset, limit }, 100)
        data.events_page = page
        data.events = items
      }
      if (include !== 'events') {
        data.diagnostics = (diagnostics ?? []).filter(
          (d) => (!diagnostics_kind || d.kind === diagnostics_kind) && (!region || d.region === region),
        )
      }
      return { data }
    },
  }),

  readTool({
    name: 'incident_screenshot',
    title: 'Снимок страницы',
    description: 'Снимок страницы в момент сбоя (картинка JPEG). Есть, если в диагностике incident_get запись screenshot с image: true.',
    toolset: 'incidents',
    scopes: ['incidents.read'],
    openWorld: true,
    input: { ...incident, region: id('Регион снимка — region той же записи диагностики') },
    run: async (params, api) => {
      const image = await api.image('/incidents/{incident}/screenshots/{region}', { params })
      return { image, data: { ...params, bytes: image.length } }
    },
  }),

  readTool({
    name: 'server_incidents',
    title: 'Инциденты сервера',
    description:
      'История инцидентов одного сервера за 7, 30 или 90 дней, включая удалённые вручную (exists: false). Вызывайте, когда важна история именно этого сервера.',
    toolset: 'incidents',
    scopes: ['incidents.read'],
    openWorld: true,
    more: 'Листайте через offset и limit.',
    input: {
      server: id('ID сервера (servers_list)'),
      period: z.enum(['7d', '30d', '90d']).optional().describe('Период, по умолчанию 7d'),
      ...localPage(50, 200),
    },
    run: async ({ server, period, ...page }, api) => {
      const { items } = await api.get<{ items: Json[] }>('/servers/{server}/incidents', { params: { server }, query: { period } })
      return { data: slicePage(items, page, 50) }
    },
  }),

  writeTool({
    name: 'incident_comment',
    title: 'Добавить комментарий',
    description: 'Добавляет комментарий в историю инцидента от имени создателя ключа. Удалить комментарий через API нельзя.',
    toolset: 'incidents',
    scopes: ['incidents.manage'],
    idempotent: false,
    destructive: false,
    input: { ...incident, text: z.string().min(1).max(10000).describe('Текст, до 10 000 символов') },
    plan: async ({ incident, text }, api) => {
      const card = await peek(() => getCard(api, incident))
      return {
        summary: 'К инциденту будет добавлен комментарий.',
        preview: { incident: card ? brief(card.incident) : { id: incident }, text },
        execute: (w) => w.send('POST', '/incidents/{incident}/comments', { params: { incident }, body: { text } }),
      }
    },
  }),

  writeTool({
    name: 'incident_assign',
    title: 'Назначить ответственного',
    description:
      'Назначает ответственного за инцидент или снимает его. Назначенному уходит уведомление. Списка участников в API нет: ID видны в names (incident_get) и actors (activity_list).',
    toolset: 'incidents',
    scopes: manage,
    idempotent: false,
    destructive: true,
    input: {
      ...incident,
      assignee_id: z.guid().nullable().describe('ID участника проекта; null — снять ответственного'),
      ...expectedVersion,
    },
    plan: (args, api) =>
      change(api, args, {
        summary: args.assignee_id ? 'Будет назначен ответственный, ему уйдёт уведомление.' : 'Ответственный будет снят.',
        method: 'PUT',
        path: '/incidents/{incident}/assignee',
        body: args.assignee_id ? { assignee_id: args.assignee_id } : {},
        preview: (cur) => ({ assignee_id: { before: cur.assignee_id || null, after: args.assignee_id } }),
      }),
  }),

  writeTool({
    name: 'incident_false_positive',
    title: 'Отметить ложным',
    description: 'Отмечает инцидент как ложное срабатывание или снимает отметку. Ложный инцидент не учитывается в аптайме и сводке.',
    toolset: 'incidents',
    scopes: manage,
    idempotent: false,
    destructive: true,
    input: { ...incident, value: z.boolean().describe('true — ложное срабатывание, false — снять отметку'), ...expectedVersion },
    plan: (args, api) =>
      change(api, args, {
        summary: args.value
          ? 'Инцидент будет отмечен ложным: он перестанет учитываться в аптайме и сводке.'
          : 'Отметка «ложное» будет снята: инцидент снова учитывается в аптайме.',
        method: 'PUT',
        path: '/incidents/{incident}/false-positive',
        body: { value: args.value },
      }),
  }),

  writeTool({
    name: 'incident_postmortem',
    title: 'Записать разбор',
    description: 'Записывает разбор инцидента (причины, что сделали, как не допустить). Прежний текст заменяется целиком; пустой текст убирает разбор.',
    toolset: 'incidents',
    scopes: manage,
    idempotent: false,
    destructive: true,
    input: {
      ...incident,
      text: z.string().max(20000).describe('Текст разбора, до 20 000 символов; пустая строка — убрать'),
      ...expectedVersion,
    },
    plan: (args, api) =>
      change(api, args, {
        summary: args.text ? 'Будет записан разбор инцидента, прежний текст заменится.' : 'Разбор инцидента будет удалён.',
        method: 'PUT',
        path: '/incidents/{incident}/postmortem',
        body: { text: args.text },
        preview: (cur) => ({ postmortem: { before: cur.postmortem ?? null, after: args.text || null } }),
      }),
  }),

  writeTool({
    name: 'incident_resolve',
    title: 'Закрыть инцидент',
    description: 'Закрывает идущий инцидент вручную, например когда сервис починили, а проверки ещё не прошли. Если сбой продолжится, откроется новый.',
    toolset: 'incidents',
    scopes: manage,
    idempotent: true,
    destructive: true,
    openWorld: true,
    input: { ...incident, ...expectedVersion },
    plan: (args, api) =>
      change(api, args, {
        summary: 'Инцидент будет закрыт вручную, вебхуки проекта получат событие о закрытии.',
        method: 'POST',
        path: '/incidents/{incident}/resolve',
        warnings: ['Открыть закрытый инцидент снова нельзя.'],
      }),
  }),

  writeTool({
    name: 'incident_analyze',
    title: 'Попросить разбор',
    description:
      'Просит Трейс AI разобрать инцидент. Новые разбираются сами: нужно, если разбора нет, он не получился или с тех пор что-то изменилось. Готов обычно за минуту — в analysis (incident_get).',
    toolset: 'incidents',
    scopes: ['incidents.manage'],
    idempotent: false,
    destructive: false,
    input: incident,
    plan: async ({ incident }, api) => {
      const card = await peek(() => getCard(api, incident))
      return {
        summary: 'Трейс AI разберёт инцидент ещё раз.',
        preview: { incident: card ? brief(card.incident) : { id: incident } },
        warnings: ['Один инцидент можно разобрать до пяти раз.'],
        execute: (w) => w.send('POST', '/incidents/{incident}/analysis', { params: { incident } }),
      }
    },
  }),

  writeTool({
    name: 'incident_delete',
    title: 'Удалить инцидент',
    description: 'Удаляет завершённый инцидент вместе с историей и диагностикой, аптайм пересчитывается без него. Необратимо. Если инцидент ошибочный — лучше incident_false_positive.',
    toolset: 'incidents',
    scopes: ['incidents.manage'],
    kind: 'delete',
    idempotent: true,
    destructive: true,
    input: incident,
    plan: async ({ incident }, api) => {
      const card = await peek(() => getCard(api, incident))
      const warnings = ['Удаление необратимо: пропадут история и диагностика, аптайм пересчитается.']
      if (card?.incident.status === 'open') warnings.push('Инцидент ещё идёт — API не даст его удалить, сначала закройте его.')
      return {
        summary: 'Инцидент будет удалён.',
        warnings,
        preview: { incident: card ? brief(card.incident) : { id: incident } },
        execute: (w) => w.send('DELETE', '/incidents/{incident}', { params: { incident } }),
      }
    },
  }),
]
