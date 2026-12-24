import type { Tool } from '../tool.js'
import { accountTools } from './account.js'
import { activityTools } from './activity.js'
import { callTools } from './calls.js'
import { incidentTools } from './incidents.js'
import { notificationTools } from './notifications.js'
import { serverTools } from './servers.js'
import { statusPageTools } from './status-pages.js'
import { webhookTools } from './webhooks.js'

export const tools: Tool[] = [
  ...accountTools,
  ...serverTools,
  ...incidentTools,
  ...statusPageTools,
  ...webhookTools,
  ...notificationTools,
  ...callTools,
  ...activityTools,
]
