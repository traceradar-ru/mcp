import { z } from 'zod'
import type { Json } from '../client.js'
import { ToolError } from '../errors.js'
import { defined, diff, readTool, requireChanges, writeTool } from '../tool.js'

const channelId = z
  .string()
  .regex(/^(email:primary|(email|telegram|max):[0-9a-fA-F-]{36})$/)
  .describe('ID канала из notifications_get: email:primary, telegram:<uuid>…')

interface Settings {
  channels: (Json & { id: string })[]
  rules: { category: string; enabled: boolean; all: boolean; targets: string[] }[]
}

const OWNER = 'Настройки личные: меняются только уведомления создателя ключа в этом проекте.'

export const notificationTools = [
  readTool({
    name: 'notifications_get',
    title: 'Каналы и правила уведомлений',
    description:
      'Каналы (почта, Telegram, MAX) и правила уведомлений создателя ключа в проекте. Вызывайте для вопросов «куда приходят уведомления» и «почему не пришло».',
    toolset: 'notifications',
    scopes: ['notifications.read'],
    input: {},
    run: async (_, api) => ({ data: await api.get('/notifications') }),
  }),

  writeTool({
    name: 'notification_channel_set',
    title: 'Включить или выключить канал',
    description: `Включает или выключает канал уведомлений в этом проекте. ${OWNER} Подключить новый канал можно только в кабинете.`,
    toolset: 'notifications',
    scopes: ['notifications.read', 'notifications.manage'],
    idempotent: true,
    destructive: true,
    input: { channel: channelId, enabled: z.boolean().describe('true — включить, false — выключить') },
    plan: async ({ channel, enabled }, api) => {
      const { channels } = await api.get<Settings>('/notifications')
      const cur = channels.find((c) => c.id === channel)
      if (!cur) throw new ToolError('Такого канала у создателя ключа нет. Список — notifications_get.')
      return {
        summary: enabled ? 'Канал будет включён в этом проекте.' : 'Канал будет выключен: уведомления проекта в него не придут.',
        preview: { channel: { id: cur.id, label: cur.label }, enabled: { before: cur.enabled, after: enabled } },
        execute: (w) => w.send('PUT', '/notifications/channels/{channel}', { params: { channel }, body: { enabled } }),
      }
    },
  }),

  writeTool({
    name: 'notification_rule_update',
    title: 'Изменить правило уведомлений',
    description: `Меняет правило для вида уведомлений: включено ли и в какие каналы. Передавайте только то, что меняется. ${OWNER}`,
    toolset: 'notifications',
    scopes: ['notifications.read', 'notifications.manage'],
    idempotent: true,
    destructive: true,
    input: {
      category: z
        .enum(['availability', 'dns', 'ssl', 'domain', 'weekly'])
        .describe('availability — сбои и медленная работа, dns — записи DNS, ssl — сертификаты, domain — срок домена, weekly — недельный отчёт'),
      enabled: z.boolean().optional().describe('Присылать ли уведомления этого вида'),
      all: z.boolean().optional().describe('true — во все включённые каналы, false — только в targets'),
      targets: z.array(channelId).max(50).optional().describe('ID каналов при all: false; список заменяется целиком'),
    },
    plan: async ({ category, ...args }, api) => {
      const changes = defined(args)
      requireChanges(changes)
      const { rules } = await api.get<Settings>('/notifications')
      const cur = rules.find((r) => r.category === category)
      if (!cur) throw new ToolError('Такого правила нет в ответе API.')
      const before = { enabled: cur.enabled, all: cur.all, targets: cur.targets }
      const next: Json & Partial<typeof before> = { ...before, ...changes }
      // Выбрали каналы — значит не «во все»
      if (args.targets?.length && args.all === undefined) next.all = false
      return {
        summary: next.enabled ? 'Правило уведомлений будет изменено.' : 'Уведомления этого вида приходить не будут.',
        preview: { category, changes: diff(before, next) },
        execute: (w) => w.send('PUT', '/notifications/rules/{category}', { params: { category }, body: next }),
      }
    },
  }),
]
