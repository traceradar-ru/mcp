import { z } from 'zod'
import type { Json, Reader, Writer } from './client.js'
import type { Toolset } from './config.js'
import { ApiError, CONFLICT_HINT, ToolError } from './errors.js'

export type Kind = 'read' | 'write' | 'delete'

export interface ToolInfo {
  name: string
  title: string
  description: string
  /** null — доступен всегда */
  toolset: Toolset | null
  /** Права ключа */
  scopes: string[]
  /** Повтор с теми же аргументами ничего не добавляет */
  idempotent: boolean
  /** Меняет или убирает существующее, а не только добавляет */
  destructive: boolean
  /** Затрагивает внешний мир: чужие сайты, письма подписчикам, публичную страницу */
  openWorld: boolean
  /** Как получить остальное, если ответ обрезан */
  more?: string
}

/** Что будет сделано. Записать можно только из execute — его вызывают после подтверждения. */
export interface Plan {
  /** Одна фраза от нас, без данных из API */
  summary: string
  /** Подробности для пользователя */
  preview: Json
  /** Важное, о чём стоит предупредить */
  warnings?: string[]
  /** Версия объекта, для которой построен план */
  version?: number
  execute(api: Writer): Promise<unknown>
}

export interface ReadResult {
  data: unknown
  image?: Buffer
}

interface Base extends ToolInfo {
  input: z.ZodObject
}
export interface ReadTool extends Base {
  kind: 'read'
  run(args: never, api: Reader): Promise<ReadResult>
}
export interface WriteTool extends Base {
  kind: 'write' | 'delete'
  plan(args: never, api: Reader): Promise<Plan>
}
export type Tool = ReadTool | WriteTool

type Args<S extends z.ZodRawShape> = z.infer<z.ZodObject<S>>
type Common = Pick<ToolInfo, 'name' | 'title' | 'description' | 'toolset' | 'scopes' | 'more'>

export function readTool<S extends z.ZodRawShape>(
  def: Common & {
    input: S
    openWorld?: boolean
    run(args: Args<S>, api: Reader): Promise<ReadResult>
  },
): ReadTool {
  return {
    ...def,
    kind: 'read',
    idempotent: true,
    destructive: false,
    openWorld: def.openWorld ?? false,
    description: describe(def.description, def.scopes),
    input: z.strictObject(def.input),
    run: def.run as ReadTool['run'],
  }
}

const confirmField = {
  confirm: z
    .boolean()
    .optional()
    .describe(
      'true — выполнить. Без него ничего не меняется: вернётся описание того, что будет сделано. Ставьте true только с согласия пользователя.',
    ),
}

export function writeTool<S extends z.ZodRawShape>(
  def: Common & {
    input: S
    kind?: 'write' | 'delete'
    idempotent: boolean
    destructive: boolean
    openWorld?: boolean
    plan(args: Args<S>, api: Reader): Promise<Plan>
  },
): WriteTool {
  return {
    ...def,
    kind: def.kind ?? 'write',
    openWorld: def.openWorld ?? false,
    description: `${describe(def.description, def.scopes)} Сначала вызовите без confirm — покажет, что будет сделано.`,
    input: z.strictObject({ ...def.input, ...confirmField }),
    plan: def.plan as WriteTool['plan'],
  }
}

function describe(text: string, scopes: string[]): string {
  if (scopes.length === 0) return `${text} Отдельное право ключа не нужно.`
  return `${text} ${scopes.length > 1 ? 'Права' : 'Право'} ключа: ${scopes.join(', ')}.`
}

// ——— Общие поля и помощники ———

export const id = (what: string) => z.guid().describe(what)
export const intIn = (min: number, max: number) => z.int().min(min).max(max)
export const dateTime = () => z.iso.datetime({ offset: true })

export const expectedVersion = {
  expected_version: z
    .int()
    .min(0)
    .optional()
    .describe('Версия из предпросмотра. Если объект с тех пор изменили, запись не выполнится.'),
}

export const localPage = (def: number, max: number) => ({
  offset: z.int().min(0).optional().describe('Сколько записей пропустить, по умолчанию 0'),
  limit: intIn(1, max).optional().describe(`Сколько записей вернуть, по умолчанию ${def}`),
})

/** Страница списка, который API отдаёт целиком. */
export function slicePage<T>(
  items: T[],
  args: { offset?: number | undefined; limit?: number | undefined },
  def: number,
) {
  const offset = args.offset ?? 0
  const page = items.slice(offset, offset + (args.limit ?? def))
  return {
    total: items.length,
    offset,
    returned: page.length,
    has_more: offset + page.length < items.length,
    items: page,
  }
}

export function checkVersion(current: number, expected: number | undefined): void {
  if (expected !== undefined && expected !== current) {
    throw new ToolError(`${CONFLICT_HINT} Ожидалась версия ${expected}, сейчас ${current}.`)
  }
}

/** Только заданные поля. */
export function defined(o: Json): Json {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
}

export function requireChanges(changes: Json): void {
  if (Object.keys(changes).length === 0) throw new ToolError('Не передано ни одного поля для изменения.')
}

const isObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v)

/** «Было → стало» по изменённым полям; содержимое секретных полей не показывается. */
export function diff(before: Json, after: Json, secret: ReadonlySet<string> = new Set()): Json {
  const out: Json = {}
  for (const key of Object.keys(after)) {
    if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue
    if (secret.has(key)) out[key] = 'новое значение (не показано)'
    else if (isObject(before[key]) && isObject(after[key])) out[key] = diff(before[key], after[key])
    else out[key] = { before: before[key] ?? null, after: after[key] }
  }
  return out
}

/** Прочитать объект для предпросмотра. Нет права на чтение — null: на само действие это не влияет. */
export async function peek<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read()
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) return null
    throw err
  }
}

/** Поля нового объекта для предпросмотра, без содержимого секретных. */
export function hide(o: Json, secret: ReadonlySet<string>): Json {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, secret.has(k) ? 'задано (не показано)' : v]))
}
