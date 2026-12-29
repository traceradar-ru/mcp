import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { DATA_MARK } from '../dist/server.js'
import { tools as defs } from '../dist/tools/index.js'
import { connect } from './client.mjs'
import { example, JPEG, KEY, operations, startMock } from './mock.mjs'

let mock, mcp
before(async () => {
  mock = await startMock()
  mcp = await connect({ TRACERADAR_API_URL: mock.url })
})
after(async () => {
  await mcp.close()
  await mock.close()
})
beforeEach(() => mock.reset())

const U = '01a236b8-2c4d-7e5f-8a9b-0c1d2e3f4a5b'
const WEBHOOK = example('GET /webhooks').webhooks[0].id
const DELIVERY = example('GET /webhooks/{webhook}/deliveries').items[1].id
const NUMBERS = example('GET /calls').numbers.map((n) => n.id)
const window = { days: [1, 2], from: '09:00', to: '21:00' }

/** Правильные аргументы каждого инструмента: новый инструмент без примера уронит тест. */
const ARGS = {
  key_info: {},
  servers_list: {},
  server_get: { server: U },
  server_report: { server: U, period: 'week', region: U, by_region: true },
  server_create: {
    name: 'API оплаты', type: 'http', target: 'https://pay.example.ru', method: 'POST', interval: 60, regions: [U], alert_mode: 'any',
    headers: [{ name: 'X-Token', value: 'tok-SECRET' }], body: '{"p":"body-SECRET"}', body_format: 'json',
    auth_type: 'basic', auth_user: 'bot', auth_password: 'pass-SECRET', ext: { screenshot: true, rules: [{ text: 'ok' }] },
  },
  server_update: { server: U, name: 'Новое имя', ext: { ssl_change: true } },
  server_set_paused: { server: U, paused: true },
  server_delete: { server: U },
  incidents_list: { servers: [U, U], status: ['open', 'resolved'], kind: 'outage', period: '7d', q: 'магазин', page: 1, per_page: 5 },
  incidents_summary: { tz: 'Europe/Moscow' },
  incident_get: { incident: U },
  incident_screenshot: { incident: U, region: U },
  server_incidents: { server: U, period: '30d' },
  incident_comment: { incident: U, text: 'Смотрим' },
  incident_assign: { incident: U, assignee_id: U },
  incident_false_positive: { incident: U, value: true },
  incident_postmortem: { incident: U, text: 'Причина: диск' },
  incident_resolve: { incident: U },
  incident_analyze: { incident: U },
  incident_delete: { incident: U },
  status_pages_list: {},
  status_page_get: { page: U },
  status_page_set_published: { page: U, published: false },
  status_reports_list: { page: U, kind: 'incident' },
  status_report_get: { page: U, report: U },
  status_report_create: {
    page: U, kind: 'incident', title: 'Сбой', status: 'investigating', body: 'Выясняем', starts_at: '2026-12-09T07:40:00Z',
    services: [{ server_id: U, status: 'degraded' }], notify: false,
  },
  status_report_update: { page: U, report: U, title: 'Другой заголовок' },
  status_report_add_update: { page: U, report: U, status: 'completed', body: 'Готово' },
  status_report_delete: { page: U, report: U },
  webhooks_list: {},
  webhook_create: { name: 'Бот', url: 'https://bot.example.ru/h', events: ['outage.opened'] },
  webhook_update: { webhook: WEBHOOK, enabled: false, retry: { count: 3 } },
  webhook_delete: { webhook: WEBHOOK },
  webhook_deliveries: { webhook: WEBHOOK, payload: true },
  webhook_delivery_retry: { webhook: WEBHOOK, delivery: DELIVERY },
  notifications_get: {},
  notification_channel_set: { channel: 'telegram:01a2372f-8e3b-7c42-a9d1-5f7e0b3c6d28', enabled: true },
  notification_rule_update: { category: 'availability', targets: ['email:primary'] },
  calls_get: {},
  calls_log: { page: 1, per_page: 20 },
  calls_settings_update: { attempts: 3 },
  calls_order_set: { ids: NUMBERS.toReversed() },
  call_number_create: { phone: '+7 916 555-12-34', user_id: U, ...window, all_servers: true },
  call_number_update: { number: NUMBERS[0], delay_minutes: 10 },
  call_number_delete: { number: NUMBERS[0] },
  activity_list: { section: 'monitoring', from: '2026-12-01T00:00:00Z', per_page: 20 },
}

test('каждый инструмент вызван, все запросы есть в спецификации, все 46 операций покрыты', async () => {
  const names = (await mcp.tools()).map((t) => t.name)
  assert.deepEqual(names.toSorted(), Object.keys(ARGS).toSorted())
  for (const def of defs) {
    const res = await mcp.call(def.name, { ...ARGS[def.name], ...(def.kind === 'read' ? {} : { confirm: true }) })
    assert.equal(res.isError, false, `${def.name}: ${res.text}`)
    assert.ok(res.text.includes(DATA_MARK), `${def.name}: нет пометки о данных`)
    res.data()
    assert.ok(!res.text.includes(KEY))
  }
  assert.deepEqual(mock.violations, [])
  const used = new Set(mock.calls.map((c) => c.id))
  assert.deepEqual(operations.map((o) => o.id).filter((id) => !used.has(id)), [])
  assert.deepEqual(mcp.protocolErrors, [])
  assert.ok(!mcp.stderr().includes(KEY))
})

test('без confirm ни один изменяющий инструмент ничего не пишет', async () => {
  for (const def of defs.filter((d) => d.kind !== 'read')) {
    for (const extra of [{}, { confirm: false }]) {
      const res = await mcp.call(def.name, { ...ARGS[def.name], ...extra })
      assert.equal(res.isError, false, `${def.name}: ${res.text}`)
      assert.match(res.text, /Пока ничего не изменено/, def.name)
      assert.match(res.text, /confirm: true/, def.name)
      assert.ok(!res.text.includes('SECRET'), `${def.name}: секрет в предпросмотре`)
    }
  }
  assert.deepEqual(mock.writes(), [])
})

test('аннотации и схемы соответствуют виду инструмента', async () => {
  const listed = new Map((await mcp.tools()).map((t) => [t.name, t]))
  for (const def of defs) {
    const t = listed.get(def.name)
    assert.match(def.name, /^[a-z]+(_[a-z]+)*$/)
    assert.equal(t.annotations.readOnlyHint, def.kind === 'read', def.name)
    if (def.kind === 'delete') assert.equal(t.annotations.destructiveHint, true, def.name)
    assert.equal('confirm' in t.inputSchema.properties, def.kind !== 'read', def.name)
    assert.equal(t.inputSchema.additionalProperties, false, def.name)
    for (const s of def.scopes) assert.ok(t.description.includes(s), def.name)
    for (const [k, p] of Object.entries(t.inputSchema.properties)) assert.ok(p.description, `${def.name}.${k}: нет описания`)
  }
  // Права берём из спецификации: инструмент не должен обещать меньше, чем нужно
  const known = new Set(operations.map((o) => o.op['x-required-scope']).filter(Boolean))
  assert.deepEqual([...new Set(defs.flatMap((d) => d.scopes))].toSorted(), [...known].toSorted())
})

test('права инструмента покрывают права его запросов', async () => {
  for (const def of defs) {
    mock.reset()
    await mcp.call(def.name, { ...ARGS[def.name], ...(def.kind === 'read' ? {} : { confirm: true }) })
    const needed = new Set(mock.calls.map((c) => operations.find((o) => o.id === c.id).op['x-required-scope']).filter(Boolean))
    for (const s of needed) {
      // Чтение ради предпросмотра необязательно: без права инструмент работает и так
      if (def.scopes.includes(s)) continue
      assert.match(s, /\.read$/, `${def.name}: в описании нет права ${s}`)
      mock.on(mock.calls.find((c) => operations.find((o) => o.id === c.id).op['x-required-scope'] === s).id, () => ({
        status: 403,
        body: { error: { code: 403, type: 'api_key_scope_missing', message: 'нет права', details: { scope: s } } },
      }))
      const res = await mcp.call(def.name, { ...ARGS[def.name], confirm: true })
      assert.equal(res.isError, false, `${def.name} без ${s}: ${res.text}`)
    }
  }
})

test('лишние и неверные аргументы не доходят до API', async () => {
  for (const [name, args] of [
    ['server_get', { server: 'не-uuid' }],
    ['server_get', { server: U, project: U }],
    ['server_get', { server: '../key' }],
    ['server_delete', { server: U, confirm: 'true' }],
    ['webhook_create', { ...ARGS.webhook_create, url: 'ftp://x', confirm: true }],
    ['webhook_create', { ...ARGS.webhook_create, retry: { count: 3, interval_sec: 61, growing: true }, confirm: true }],
    ['notification_channel_set', { channel: 'telegram:../../key', enabled: true, confirm: true }],
    ['status_report_create', { ...ARGS.status_report_create, services: [{ server_id: U }], confirm: true }],
    ['server_update', { server: U, confirm: true }],
  ]) {
    const res = await mcp.call(name, args)
    assert.equal(res.isError, true, `${name} ${JSON.stringify(args)}`)
  }
  assert.deepEqual(mock.calls, [])
})

test('снимок отдаётся картинкой, большой или не JPEG — нет', async () => {
  const id = 'GET /incidents/{incident}/screenshots/{region}'
  const args = ARGS.incident_screenshot
  const ok = await mcp.call('incident_screenshot', args)
  const image = ok.content.find((c) => c.type === 'image')
  assert.equal(image.mimeType, 'image/jpeg')
  assert.deepEqual(Buffer.from(image.data, 'base64'), JPEG)
  assert.match(ok.text, /снимки|данные/)

  const jpeg = { 'content-type': 'image/jpeg' }
  mock.on(id, () => ({ headers: jpeg, body: Buffer.concat([JPEG, Buffer.alloc(2 * 1024 * 1024)]) }))
  assert.match((await mcp.call('incident_screenshot', args)).text, /больше 2 МБ/)
  mock.on(id, () => ({ headers: jpeg, body: Buffer.from('<html>') }))
  assert.equal((await mcp.call('incident_screenshot', args)).isError, true)
  mock.on(id, () => ({ headers: { 'content-type': 'text/html' }, body: JPEG }))
  assert.equal((await mcp.call('incident_screenshot', args)).isError, true)
})
