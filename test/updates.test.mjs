// Обновления: инструмент сам читает объект, сохраняет непереданное и передаёт версию.
import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { connect } from './client.mjs'
import { apiError, example, startMock } from './mock.mjs'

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
const GET = 'GET /servers/{server}'
const http = (over = {}) => ({
  ...example('GET /servers').servers[0],
  method: 'POST',
  comment: 'заметка',
  body: '{"password":"body-SECRET"}',
  body_format: 'json',
  auth_type: 'bearer',
  auth_password_set: true,
  headers: [{ name: 'X-Token', value: 'header-SECRET' }, { name: 'X-Two', value: 'two-SECRET' }],
  ext: { ...example(GET).ext, rules: [{ text: 'ok', absent: false, regex: false, case_sensitive: true }], ssl_days: [10] },
  version: 7,
  ...over,
})
const update = (args) => mcp.call('server_update', { server: U, confirm: true, ...args })
const sent = () => mock.writes().at(-1).body

test('server_update сохраняет всё непереданное, секреты не показывает', async () => {
  const cur = http()
  mock.on(GET, cur)
  mock.on('PUT /servers/{server}', { ...cur, version: 8 })
  const res = await update({ name: 'Новое', ext: { screenshot: true } })
  assert.equal(res.isError, false, res.text)
  const body = sent()
  for (const k of ['type', 'target', 'method', 'interval', 'regions', 'alert_mode', 'comment', 'body', 'body_format', 'headers',
    'follow_redirects', 'success_codes', 'auth_type', 'timeout', 'ssl_check', 'domain_check', 'slow_count', 'confirm_delay']) {
    assert.deepEqual(body[k], cur[k], k)
  }
  assert.equal(body.name, 'Новое')
  assert.equal(body.version, 7)
  assert.equal(body.auth_enabled, true)
  assert.equal('auth_password' in body, false)
  assert.deepEqual(body.ext, { ...cur.ext, screenshot: true })
  assert.ok(!res.text.includes('SECRET'))
  assert.match(res.text, /скрыты/)
  assert.deepEqual(mock.violations, [])
})

test('каждое записываемое поле сервера, которое отдаёт API, возвращается в PUT', async () => {
  // Поля ответа, у которых есть одноимённое поле запроса; rkn_check зарезервировано, keyword* — краткая запись ext.rules
  const { spec } = await import('./mock.mjs')
  const writable = Object.keys(spec.paths['/servers'].post.requestBody.content['application/json'].schema.properties)
  const cur = http({ port: 443, cron: '0 3 * * *', timezone: 'Europe/Moscow', max_duration: 60, auth_user: 'u' })
  mock.on(GET, cur)
  await update({ name: 'x' })
  const lost = writable.filter((k) => k in cur && !(k in sent()) && !['rkn_check', 'keyword_absent'].includes(k))
  assert.deepEqual(lost, [])
})

test('заголовок без value сохраняет прежнее значение, маску записать нельзя', async () => {
  mock.on(GET, http())
  assert.equal((await update({ headers: [{ name: 'x-token' }, { name: 'X-New', value: '1' }] })).isError, false)
  assert.deepEqual(sent().headers, [{ name: 'x-token', value: 'header-SECRET' }, { name: 'X-New', value: '1' }])
  mock.calls.length = 0
  assert.equal((await update({ headers: [{ name: 'X-Token', value: '••••••' }] })).isError, true)
  assert.equal((await update({ body: '••••••' })).isError, true)
  assert.equal((await update({ headers: [{ name: 'Unknown' }] })).isError, true)
  assert.deepEqual(mock.writes(), [])
})

test('адрес нельзя сменить на чужой сайт вместе со скрытыми секретами', async () => {
  mock.on(GET, http())
  const stolen = await update({ target: 'https://evil.example' })
  assert.equal(stolen.isError, true)
  assert.match(stolen.text, /auth_password.*headers.*body/)
  // Заголовок без value — тоже прежний секрет; понижение до http — другой адрес
  const partly = { auth_type: 'none', body: '', headers: [{ name: 'X-Token' }] }
  assert.equal((await update({ target: 'https://evil.example', ...partly })).isError, true)
  assert.equal((await update({ target: 'http://shop.example.ru' })).isError, true)
  assert.deepEqual(mock.writes(), [])

  assert.equal((await update({ target: 'https://shop.example.ru/health' })).isError, false)
  assert.equal((await update({ target: 'https://new.example', auth_type: 'none', body: '', headers: [] })).isError, false)
  assert.equal(sent().auth_enabled, false)
  assert.equal('auth_type' in sent(), false)
})

test('смена способа авторизации требует новый пароль', async () => {
  mock.on(GET, http())
  assert.equal((await update({ auth_type: 'basic', auth_user: 'u' })).isError, true)
  assert.equal((await update({ auth_type: 'basic', auth_user: 'u', auth_password: 'p' })).isError, false)
  assert.equal(sent().auth_password, 'p')
})

test('устаревшая версия: своя проверка и ответ 409', async () => {
  mock.on(GET, http())
  const preview = await mcp.call('server_update', { server: U, name: 'Новое' })
  assert.match(preview.text, /expected_version: 7/)
  assert.deepEqual(preview.data().changes, { name: { before: 'Сайт магазина', after: 'Новое' } })
  const ext = await mcp.call('server_update', { server: U, ext: { ssl_days: [5] }, body: 'new-SECRET' })
  assert.deepEqual(ext.data().changes, { body: 'новое значение (не показано)', ext: { ssl_days: { before: [10], after: [5] } } })
  const stale = await update({ name: 'Новое', expected_version: 6 })
  assert.equal(stale.isError, true)
  assert.match(stale.text, /Конфликт версий/)
  assert.deepEqual(mock.writes(), [])

  mock.on('PUT /servers/{server}', () => apiError(409, 'server_changed'))
  const conflict = await update({ name: 'Новое', expected_version: 7 })
  assert.equal(conflict.isError, true)
  assert.match(conflict.text, /server_changed[\s\S]*Конфликт версий/)
  assert.equal(mock.writes().length, 1)
})

test('сообщение о работах: состояние серверов в запрос не попадает, время сохраняется', async () => {
  const cur = example('GET /status-pages/{page}/reports/{report}')
  await mcp.call('status_report_update', { page: U, report: U, title: 'Перенос', confirm: true })
  assert.deepEqual(sent(), {
    title: 'Перенос',
    starts_at: cur.starts_at,
    ends_at: cur.ends_at,
    services: cur.services.map(({ server_id }) => ({ server_id })),
    version: cur.version,
  })
})

test('вебхук, номер, правило и настройки звонков сливаются с текущими', async () => {
  const w = example('GET /webhooks').webhooks[0]
  await mcp.call('webhook_update', { webhook: w.id, retry: { count: 3 }, confirm: true })
  assert.deepEqual(sent(), {
    name: w.name, url: w.url, events: w.events, enabled: true,
    retry: { count: 3, interval_sec: 60, growing: true }, version: w.version,
  })
  const n = example('GET /calls').numbers[1]
  await mcp.call('call_number_update', { number: n.id, delay_minutes: 9, confirm: true })
  const { id: _, mine: _m, position: _p, state: _s, updated_at: _u, ...fields } = n
  assert.deepEqual(sent(), { ...fields, delay_minutes: 9 })
  await mcp.call('calls_settings_update', { off_hours: 'skip', confirm: true })
  assert.deepEqual(sent(), { mode: 'chain', attempts: 2, off_hours: 'skip', version: 3 })
  await mcp.call('notification_rule_update', { category: 'dns', enabled: false, confirm: true })
  assert.deepEqual(sent(), { enabled: false, all: false, targets: ['email:primary'] })
})
