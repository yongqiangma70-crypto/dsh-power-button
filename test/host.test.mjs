import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import {
  createPowerService,
  createRoute,
  helperArguments,
  isDesktopRuntime,
  powerLogFile,
  powershellPath,
} from '../index.js'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

const desktopRuntime = () => ({
  desktop: true,
  appExe: 'C:\\Program Files\\DeepSeek Harness\\DeepSeek Harness.exe',
  mainPid: 4242,
  hostPid: 4343,
})

test('desktop detection requires the Electron image running as node with an open IPC channel', () => {
  const base = { versions: { electron: '40.0.0' }, env: { ELECTRON_RUN_AS_NODE: '1' }, execPath: 'C:\\Program Files\\DeepSeek Harness\\DeepSeek Harness.exe', send: () => {} }
  assert.equal(isDesktopRuntime(base), true)
  assert.equal(isDesktopRuntime({ ...base, versions: {} }), false)
  assert.equal(isDesktopRuntime({ ...base, env: {} }), false)
  assert.equal(isDesktopRuntime({ ...base, send: undefined }), false)
  assert.equal(isDesktopRuntime({ ...base, execPath: '/usr/bin/node' }), false)
})

test('log file sits beside the bundle and honours config.logFile', () => {
  const pluginDir = 'C:\\plugins\\dsh-power-button'
  assert.equal(powerLogFile(undefined, { pluginDir }), join(pluginDir, 'logs', 'dsh-power-button.log'))
  assert.equal(powerLogFile({}, { pluginDir }), join(pluginDir, 'logs', 'dsh-power-button.log'))
  assert.equal(powerLogFile({ logFile: 'C:\\logs\\power.log' }, { pluginDir }), 'C:\\logs\\power.log')
  assert.equal(powerLogFile({ logFile: 'trace\\power.log' }, { pluginDir }), join(pluginDir, 'trace\\power.log'))
  assert.equal(powerLogFile({ logFile: '   ' }, { pluginDir }), join(pluginDir, 'logs', 'dsh-power-button.log'))
})

test('helper arguments carry both pids and switch to quit-only mode', () => {
  const shared = { mainPid: 11, hostPid: 22, appExe: 'C:\\Program Files\\DeepSeek Harness\\DeepSeek Harness.exe', logFile: 'C:\\logs\\p.log' }
  const restart = helperArguments({ ...shared, action: 'restart' })
  const quit = helperArguments({ ...shared, action: 'quit' })
  assert.deepEqual(restart.slice(0, 5), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle'])
  assert.equal(restart[restart.indexOf('-MainPid') + 1], '11')
  assert.equal(restart[restart.indexOf('-HostPid') + 1], '22')
  assert.equal(restart.includes('-QuitOnly'), false)
  assert.equal(quit.includes('-QuitOnly'), true)
})

test('powershell falls back to PATH when the system copy is missing', () => {
  const env = { SystemRoot: 'C:\\Windows' }
  assert.match(powershellPath(env, () => true), /WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/)
  assert.equal(powershellPath(env, () => false), 'powershell.exe')
})

test('service refuses non-desktop restarts and unknown actions', async () => {
  const service = createPowerService({ runtime: () => ({ ...desktopRuntime(), desktop: false }), spawnHelper: () => assert.fail('must not spawn') })
  assert.equal((await service.run('restart')).code, 'desktop_required')
  assert.equal((await service.run('explode')).code, 'invalid_action')
  assert.equal(service.status().desktop, false)
})

test('service spawns one helper and reports status', async () => {
  const spawned = []
  const service = createPowerService({
    runtime: desktopRuntime,
    logFile: 'C:\\logs\\p.log',
    spawnHelper: async request => { spawned.push(request); return 999 },
  })
  assert.deepEqual(service.status(), {
    desktop: true,
    appExe: 'C:\\Program Files\\DeepSeek Harness\\DeepSeek Harness.exe',
    mainPid: 4242,
    hostPid: 4343,
    pending: false,
    logFile: 'C:\\logs\\p.log',
  })
  assert.deepEqual(await service.run('restart'), { ok: true, accepted: true, helperPid: 999, action: 'restart' })
  assert.equal(spawned.length, 1)
  assert.deepEqual(spawned[0], { ...desktopRuntime(), action: 'restart', logFile: 'C:\\logs\\p.log' })
  assert.equal(service.status().pending, false)
})

test('a second request while one is in flight is rejected as pending', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const service = createPowerService({ runtime: desktopRuntime, spawnHelper: async () => { await gate; return 1 } })
  const first = service.run('restart')
  assert.deepEqual(await service.run('quit'), { ok: false, code: 'pending' })
  assert.equal(service.status().pending, true)
  release()
  assert.equal((await first).ok, true)
})

test('spawn failures surface as spawn_failed without throwing', async () => {
  const service = createPowerService({ runtime: desktopRuntime, spawnHelper: async () => { throw new Error('nope') } })
  assert.deepEqual(await service.run('quit'), { ok: false, code: 'spawn_failed', detail: 'nope' })
})

async function call(route, body, method = 'POST') {
  const response = await route.fetch(new Request('http://127.0.0.1/api/dsh-power/restart', {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }))
  return { status: response.status, json: await response.json() }
}

test('route answers the client rpc envelope', async () => {
  const service = createPowerService({ runtime: desktopRuntime, spawnHelper: async () => 7 })
  const route = createRoute(service)
  assert.equal(route.path, '/api/dsh-power/restart')
  assert.deepEqual(route.methods, ['POST'])
  const ok = await call(route, { type: 'client-request', method: 'dsh-power/restart', rpcId: 'r1', payload: { action: 'status' } }, 'POST')
  assert.equal(ok.status, 200)
  assert.equal(ok.json.type, 'server-response')
  assert.equal(ok.json.rpcId, 'r1')
  assert.equal(ok.json.result.ok, true)
  assert.equal(ok.json.result.value.desktop, true)
})

test('route rejects foreign methods, bad bodies and unknown actions', async () => {
  const route = createRoute(createPowerService({ runtime: desktopRuntime, spawnHelper: async () => 1 }))
  const wrongMethod = await call(route, { type: 'client-request', method: 'other/rpc', rpcId: 'r2', payload: { action: 'status' } })
  assert.equal(wrongMethod.status, 400)
  assert.equal(wrongMethod.json.rpcId, 'r2')
  const wrongType = await call(route, { type: 'other', rpcId: 'r3', payload: { action: 'status' } })
  assert.equal(wrongType.status, 400)
  const wrongAction = await call(route, { type: 'client-request', method: 'dsh-power/restart', rpcId: 'r4', payload: { action: 'nuke' } })
  assert.equal(wrongAction.status, 400)
  const broken = await route.fetch(new Request('http://127.0.0.1/api/dsh-power/restart', { method: 'POST', body: 'not json' }))
  assert.equal(broken.status, 400)
})

test('bundle assets keep the declarations the plugin manager reads', async () => {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  assert.equal(pkg.name, '@local/dsh-power-button')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-sidebar'))
  for (const locale of ['zh', 'en']) {
    const dict = JSON.parse(await readFile(join(root, 'locale', `${locale}.json`), 'utf8'))
    assert.ok(dict.meta.title.length > 0)
    assert.ok(dict.meta.description.length > 20)
  }
  const client = await readFile(join(root, 'client.js'), 'utf8')
  assert.match(client, /data-dshm-footer-group/)
  // The pill owner keeps the DOM order; the button only claims the visual front.
  assert.match(client, /\.dsh-power\{[^}]*order:-1/)
  assert.doesNotMatch(client, /insertBefore\(host/)
  assert.match(client, /__ModuleLoader__\.load\(\{\s*id: '@local\/dsh-power-button'/)
  assert.ok(pkg.files.includes('power-launch.vbs'))
  assert.ok((await stat(join(root, 'power-launch.vbs'))).size > 0)
})
