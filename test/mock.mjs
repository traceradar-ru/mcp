// Мок API: отвечает примерами из spec/openapi.json и отвергает всё, чего в спецификации нет.
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'

export const spec = JSON.parse(readFileSync(new URL('../spec/openapi.json', import.meta.url), 'utf8'))
export const KEY = 'traceradar_TESTKEYtestkey0123456789'

export const operations = Object.entries(spec.paths).flatMap(([path, methods]) =>
  Object.entries(methods).map(([method, op]) => ({ id: `${method.toUpperCase()} ${path}`, method: method.toUpperCase(), path, op })),
)

export const example = (id) => {
  const { op } = operations.find((o) => o.id === id)
  const ok = Object.entries(op.responses).find(([code]) => code.startsWith('2'))[1]
  return structuredClone(ok.content['application/json'].example)
}

const schemaOf = (id) => operations.find((o) => o.id === id).op.requestBody?.content['application/json'].schema

// В спецификации у этих PUT перечислены только дополнительные поля, остальные — «как при создании» (так в документации)
const LIKE_CREATE = { 'PUT /servers/{server}': 'POST /servers', 'PUT /calls/numbers/{number}': 'POST /calls/numbers' }

function bodySchema(id) {
  const own = schemaOf(id)
  if (!LIKE_CREATE[id]) return own
  const base = schemaOf(LIKE_CREATE[id])
  return { ...own, properties: { ...base.properties, ...own.properties }, required: [...base.required, ...own.required] }
}

const TYPES = {
  string: (v) => typeof v === 'string',
  integer: Number.isInteger,
  boolean: (v) => typeof v === 'boolean',
  array: Array.isArray,
  object: (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
}

function check(schema, value, at, errors) {
  if (!TYPES[schema.type](value)) return errors.push(`${at}: не ${schema.type}`)
  if (schema.type === 'array') value.forEach((v, i) => check(schema.items, v, `${at}[${i}]`, errors))
  if (schema.type === 'object') {
    for (const name of schema.required ?? []) if (!(name in value)) errors.push(`${at}.${name}: нет обязательного поля`)
    for (const [k, v] of Object.entries(value)) {
      if (!schema.properties[k]) errors.push(`${at}.${k}: такого поля нет в спецификации`)
      else check(schema.properties[k], v, `${at}.${k}`, errors)
    }
  }
}

export const apiError = (status, type, extra = {}, headers = {}) => ({
  status,
  headers,
  body: { error: { code: status, type, message: `сообщение ${type}`, ...extra } },
})

export async function startMock() {
  /** Все запросы и всё, что в них не по спецификации */
  const calls = []
  const violations = []
  const overrides = new Map()

  const http = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const raw = Buffer.concat(chunks).toString('utf8')
    const url = new URL(req.url, 'http://mock')
    const path = url.pathname.replace(/^\/api\/external\/v1/, '')
    const reply = ({ status = 200, headers = {}, body }) => {
      const data = Buffer.isBuffer(body) ? body : body === undefined ? '' : JSON.stringify(body)
      res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(data)
    }

    const match = operations
      .filter((o) => o.method === req.method)
      .map((o) => ({ ...o, m: new RegExp(`^${o.path.replace(/\{\w+\}/g, '([^/]+)')}$`).exec(path) }))
      .filter((o) => o.m)
      .sort((a, b) => a.m.length - b.m.length)[0] // точный путь важнее пути с параметром
    if (!match) {
      violations.push(`${req.method} ${path}: нет в спецификации`)
      return reply(apiError(404, 'not_found'))
    }
    const body = raw ? JSON.parse(raw) : undefined
    const call = { id: match.id, path, query: Object.fromEntries(url.searchParams), body }
    calls.push(call)
    if (req.headers.authorization !== `Bearer ${KEY}`) return reply(apiError(401, 'api_key_invalid'))

    const errors = []
    const known = (match.op.parameters ?? []).filter((p) => p.in === 'query').map((p) => p.name)
    for (const q of url.searchParams.keys()) if (!known.includes(q)) errors.push(`параметра ${q} нет`)
    const schema = bodySchema(match.id)
    if (schema) {
      if (req.headers['content-type'] !== 'application/json') errors.push('нет Content-Type')
      check(schema, body, 'body', errors)
    } else if (body !== undefined) errors.push('лишнее тело')
    if (errors.length) {
      violations.push(...errors.map((e) => `${match.id}: ${e}`))
      return reply(apiError(422, 'unprocessable_entity', { fields: errors.map((message) => ({ field: '', message })) }))
    }

    if (overrides.has(match.id)) return reply(await overrides.get(match.id)(call))
    const [code, ok] = Object.entries(match.op.responses).find(([c]) => c.startsWith('2'))
    if (ok.content?.['image/jpeg']) return reply({ headers: { 'content-type': 'image/jpeg' }, body: JPEG })
    reply({ status: Number(code), body: ok.content?.['application/json'].example })
  })
  await new Promise((r) => http.listen(0, '127.0.0.1', r))

  return {
    url: `http://127.0.0.1:${http.address().port}/api/external/v1`,
    calls,
    violations,
    /** Ответ на операцию: объект — тело 200, функция — { status, headers, body } */
    on: (id, answer) => {
      if (!operations.some((o) => o.id === id)) throw new Error(`Нет операции ${id}`)
      overrides.set(id, typeof answer === 'function' ? answer : () => ({ body: answer }))
    },
    writes: () => calls.filter((c) => !c.id.startsWith('GET ')),
    reset: () => {
      calls.length = 0
      overrides.clear()
    },
    close: () => {
      http.closeAllConnections()
      return new Promise((r) => http.close(r))
    },
  }
}

export const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 0xff, 0xd9])
