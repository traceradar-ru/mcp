#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { loadConfig, VERSION } from './config.js'
import { createServer, enabledTools } from './server.js'

// stdout занят протоколом MCP: всё для человека — только в stderr
const log = (text: string) => process.stderr.write(`traceradar-mcp: ${text}\n`)

const HELP = `traceradar-mcp ${VERSION} — MCP-сервер Трейс Радар (stdio)

Запускать вручную не нужно: это делает MCP-клиент (Claude, Cursor, VS Code, Codex…).
Настройка — переменными окружения:

  TRACERADAR_API_KEY       ключ API проекта (обязательно)
  TRACERADAR_READ_ONLY=1   только чтение
  TRACERADAR_TOOLSETS      группы инструментов через запятую
  TRACERADAR_SKIP_CONFIRM=1  не спрашивать confirm (кроме удаления)
  TRACERADAR_API_URL       другой адрес API

Подробно: https://github.com/traceradar-ru/mcp`

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (args.length > 0) {
    if (args.length === 1 && (args[0] === '--version' || args[0] === '-v')) return console.log(VERSION)
    if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) return console.log(HELP)
    // Аргументы не повторяем: в них могли по ошибке передать ключ
    log('аргументы не принимаются. Ключ и настройки задаются переменными окружения, см. --help.')
    process.exitCode = 2
    return
  }

  const config = loadConfig(process.env)
  for (const w of config.warnings) log(w)
  if (config.problem) log(config.problem)

  // Клиент закрылся — писать больше некуда
  process.stdout.on('error', () => process.exit(0))
  const server = createServer(config)
  await server.connect(new StdioServerTransport())
  log(`${VERSION} готов, инструментов: ${enabledTools(config).length}${config.readOnly ? ', только чтение' : ''}.`)
  if (process.stdin.isTTY) log('ждёт MCP-клиента на stdin. Для выхода — Ctrl+C, справка — --help.')
}

main().catch((err: unknown) => {
  log(`не удалось запустить (${err instanceof Error ? err.name : 'ошибка'}).`)
  process.exitCode = 1
})
