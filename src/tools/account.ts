import { readTool } from '../tool.js'

export const accountTools = [
  readTool({
    name: 'key_info',
    title: 'Проверить ключ',
    description:
      'Показывает проект, права и срок действия ключа API. Вызывайте первым, если непонятно, что доступно, или другой инструмент ответил, что нет права.',
    toolset: null,
    scopes: [],
    input: {},
    run: async (_, api) => ({ data: await api.get('/key') }),
  }),
]
