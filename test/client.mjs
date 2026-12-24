// Настоящий MCP-клиент, запускающий собранный dist, как это делают программы-клиенты.
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { KEY } from './mock.mjs'

export const ENTRY = process.env.TRACERADAR_MCP_ENTRY ?? fileURLToPath(new URL('../dist/index.js', import.meta.url))

export async function connect(env = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [ENTRY],
    env: { TRACERADAR_API_KEY: KEY, ...env },
    stderr: 'pipe',
  })
  let stderr = ''
  transport.stderr.on('data', (d) => (stderr += d))
  const client = new Client({ name: 'test', version: '0' })
  const protocolErrors = []
  client.onerror = (e) => protocolErrors.push(e) // сюда попадёт любой мусор в stdout
  await client.connect(transport)

  return {
    client,
    protocolErrors,
    stderr: () => stderr,
    tools: async () => (await client.listTools()).tools,
    call: async (name, args = {}) => {
      const res = await client.callTool({ name, arguments: args })
      const text = res.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n')
      return { ...res, text, isError: res.isError === true, data: () => JSON.parse(text.split('\n').at(-1)) }
    },
    close: () => client.close(),
  }
}
