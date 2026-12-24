// README и описания пакета не должны расходиться с кодом.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { TOOLSETS } from '../dist/config.js'
import { tools } from '../dist/tools/index.js'

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')
const json = (name) => JSON.parse(read(name))
const scopes = (t) => t.scopes.map((s) => `\`${s}\``).join(', ') || '—'
/** Строки таблиц, которые начинаются с имени инструмента */
const rows = (md) => md.split(/^## (?:Инструменты|Tools)$/m)[1].split(/^## /m)[0].split('\n').filter((l) => /^\| `[a-z]+(_[a-z]+)*` \|/.test(l))

test('таблица инструментов в README.md совпадает с кодом', () => {
  const kind = { read: 'чтение', write: 'изменение', delete: 'удаление' }
  assert.deepEqual(rows(read('README.md')), tools.map((t) => `| \`${t.name}\` | ${t.title} | ${scopes(t)} | ${kind[t.kind]} |`))
})

test('таблица инструментов в README.en.md совпадает с кодом', () => {
  assert.deepEqual(
    rows(read('README.en.md')),
    tools.map((t) => `| \`${t.name}\` | ${t.toolset ? `\`${t.toolset}\`` : 'always'} | ${scopes(t)} | ${t.kind} |`),
  )
})

test('переменные и группы описаны в обоих README и server.json', () => {
  const env = ['TRACERADAR_API_KEY', 'TRACERADAR_READ_ONLY', 'TRACERADAR_TOOLSETS', 'TRACERADAR_SKIP_CONFIRM', 'TRACERADAR_API_URL']
  for (const file of ['README.md', 'README.en.md']) for (const s of [...env, ...TOOLSETS]) assert.ok(read(file).includes(`\`${s}\``), `${file}: ${s}`)
  const [pkg] = json('server.json').packages
  assert.deepEqual(pkg.environmentVariables.map((v) => v.name), env.slice(0, 4))
  for (const s of TOOLSETS) assert.ok(pkg.environmentVariables[2].description.includes(s))
})

test('примеры настроек — корректный JSON с нужной командой', () => {
  for (const file of ['README.md', 'README.en.md']) {
    const blocks = [...read(file).matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]))
    assert.ok(blocks.length > 1)
    for (const b of blocks) {
      const s = (b.mcpServers ?? b.servers).traceradar
      assert.equal(s.command, 'npx')
      assert.deepEqual(s.args, ['-y', '@traceradar/mcp'])
      assert.ok(s.env.TRACERADAR_API_KEY)
    }
  }
})

test('server.json, package.json и lock — одна версия, одно имя, без удалённого адреса', () => {
  const pkg = json('package.json')
  const server = json('server.json')
  assert.equal(server.name, pkg.mcpName)
  assert.equal(server.version, pkg.version)
  assert.equal(server.packages[0].version, pkg.version)
  assert.equal(server.packages[0].identifier, pkg.name)
  assert.equal(json('package-lock.json').version, pkg.version)
  assert.ok(server.description.length <= 100)
  assert.equal('remotes' in server, false)
})
