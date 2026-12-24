import { z } from 'zod'
import { dateTime, intIn, readTool } from '../tool.js'

export const activityTools = [
  readTool({
    name: 'activity_list',
    title: 'История действий',
    description:
      'Кто, что и когда изменил в проекте, новые сверху: было → стало, участник или ключ API, IP. Вызывайте для вопросов «кто поставил на паузу», «что меняли перед сбоем».',
    toolset: 'activity',
    scopes: ['activity.read'],
    more: 'Листайте через page, уменьшите per_page или уточните фильтры.',
    input: {
      section: z
        .enum(['monitoring', 'incidents', 'status_pages', 'notifications', 'webhooks', 'api', 'team'])
        .optional()
        .describe('Раздел'),
      action: z.string().max(100).optional().describe('Одно действие, например server.paused (список — в sections ответа)'),
      actor: z.string().max(100).optional().describe('Автор: ID участника, ID ключа API или system (список — в actors ответа)'),
      from: dateTime().optional().describe('С этого момента (ISO 8601)'),
      to: dateTime().optional().describe('До этого момента, не включая'),
      q: z.string().max(100).optional().describe('Часть названия объекта или ключа API'),
      page: intIn(1, 10000).optional().describe('Страница, по умолчанию 1'),
      per_page: intIn(1, 100).optional().describe('Записей на странице, по умолчанию 50'),
    },
    run: async (query, api) => ({ data: await api.get('/activity', { query }) }),
  }),
]
