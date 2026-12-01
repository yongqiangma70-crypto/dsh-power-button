/**
 * Host half of the power-button bundle.
 *
 * The Client cannot stop the desktop app: Electron's main process exposes no
 * quit/relaunch bridge to the renderer, and the Host process has no handle on
 * the Electron `app` object. So this plugin hands the work to a separate
 * Windows helper (`power-helper.ps1`) that:
 *
 *   1. waits a moment, so this HTTP reply reaches the Client,
 *   2. terminates the Electron main process (the Host's parent),
 *   3. waits for this Host to finish its graceful shutdown (the Desktop Host
 *      runs stop() on IPC `disconnect`, which flushes session state),
 *   4. optionally starts the app again.
 *
 * The Reply only reports that the helper was spawned; the Client shows
 * "restarting" and the window disappears shortly after.
 */
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const NS = '@local/dsh-power-button'
const ROUTE_PATH = '/api/dsh-power/restart'
const RPC_METHOD = 'dsh-power/restart'
const ACTIONS = new Set(['status', 'restart', 'quit'])
const HELPER_PATH = join(dirname(fileURLToPath(import.meta.url)), 'power-helper.ps1')
const LAUNCH_DELAY_MS = 1500
const HOST_WAIT_MS = 20000

/** True only inside the Desktop Host (Electron binary acting as Node, spawned by the shell). */
export function isDesktopRuntime(runtime) {
  const { versions, env, execPath, send } = runtime
  return Boolean(
    versions && typeof versions.electron === 'string'
    && env && env.ELECTRON_RUN_AS_NODE === '1'
    && typeof send === 'function'
    && typeof execPath === 'string' && /\.exe$/i.test(execPath),
  )
}

const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url))

/** Local `yyyy-MM-dd HH:mm:ss.fff`, matching the helper script's log stamps. */
function localStamp(date = new Date()) {
  const pad = (value, width = 2) => String(value).padStart(width, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
}

/**
 * Absolute log path. The default keeps the file beside this bundle instead of
 * under the user profile, so a system-drive-hostile disk layout still works;
 * `config.logFile` (absolute, or relative to the bundle) overrides it.
 */
export function powerLogFile(config = undefined, { pluginDir = PLUGIN_DIR } = {}) {
  const configured = config && typeof config.logFile === 'string' ? config.logFile.trim() : ''
  if (configured !== '') {
    const expanded = configured.startsWith('~') ? join(homedir(), configured.slice(1)) : configured
    return isAbsolute(expanded) ? expanded : join(pluginDir, expanded)
  }
  return join(pluginDir, 'logs', 'dsh-power-button.log')
}

export function helperArguments({ mainPid, hostPid, appExe, logFile, action, delayMs = LAUNCH_DELAY_MS, waitMs = HOST_WAIT_MS }) {
  const args = [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
    '-File', HELPER_PATH,
    '-MainPid', String(mainPid),
    '-HostPid', String(hostPid),
    '-AppExe', appExe,
    '-LogFile', logFile,
    '-DelayMs', String(delayMs),
    '-WaitMs', String(waitMs),
  ]
  if (action === 'quit') args.push('-QuitOnly')
  // The launcher itself is a child of the Host and dies with it; it only hands
  // the real work to a WMI-created process that outlives the shutdown.
  args.push('-Launcher')
  return args
}

export function powershellPath(env = process.env, exists = existsSync) {
  const direct = env && typeof env.SystemRoot === 'string' && env.SystemRoot !== ''
    ? join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
  return exists(direct) ? direct : 'powershell.exe'
}

export function createPowerService({ runtime, spawnHelper = spawnHelperProcess, logFile = powerLogFile(), log = () => {} } = {}) {
  let pending = null
  const facts = runtime()
  return {
    status() {
      return {
        desktop: facts.desktop,
        appExe: facts.desktop ? facts.appExe : null,
        mainPid: facts.desktop ? facts.mainPid : null,
        hostPid: facts.hostPid,
        pending: pending !== null,
        logFile,
      }
    },
    async run(action) {
      if (!ACTIONS.has(action)) return { ok: false, code: 'invalid_action' }
      if (action === 'status') return { ok: true, ...this.status() }
      if (!facts.desktop) return { ok: false, code: 'desktop_required' }
      if (pending !== null) return { ok: false, code: 'pending' }
      pending = Promise.resolve().then(async () => {
        log(`[${NS}] ${action}: spawning helper for main ${facts.mainPid} / host ${facts.hostPid}`)
        const pid = await spawnHelper({ ...facts, action, logFile })
        return { ok: true, accepted: true, helperPid: pid, action }
      }).catch(error => {
        const detail = error && typeof error.message === 'string' ? error.message : String(error)
        log(`[${NS}] ${action}: helper spawn failed: ${detail}`)
        return { ok: false, code: 'spawn_failed', detail }
      }).finally(() => { pending = null })
      return pending
    },
  }
}

export async function spawnHelperProcess({ mainPid, hostPid, appExe, logFile, action }) {
  mkdirSync(dirname(logFile), { recursive: true })
  const args = helperArguments({ mainPid, hostPid, appExe, logFile, action })
  // NOT detached: on Windows `detached` maps to DETACHED_PROCESS, which leaves the
  // child without a console; a console host such as powershell.exe then exits
  // immediately without running the script (measured: exit 0, nothing logged).
  // A normal child keeps running as an independent process after the Host exits,
  // which is all the helper needs.
  const child = spawn(powershellPath(), args, {
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env },
  })
  await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('spawn', resolve)
  })
  child.unref()
  return child.pid ?? null
}

export function createRoute(service) {
  const reply = (rpcId, result, status = 200) => new Response(JSON.stringify({
    type: 'server-response',
    rpcId,
    result,
  }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })

  return {
    path: ROUTE_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      let body
      try {
        body = await request.json()
      } catch {
        return reply('invalid', { ok: false, error: { code: 'bad_request', message: 'Invalid request' } }, 400)
      }
      if (body && body.type !== 'client-request') {
        return reply('invalid', { ok: false, error: { code: 'bad_request', message: 'Invalid request' } }, 400)
      }
      const rpcId = body && typeof body.rpcId === 'string' ? body.rpcId : 'invalid'
      if (!body || body.method !== RPC_METHOD || !ACTIONS.has(body.payload && body.payload.action)) {
        return reply(rpcId, { ok: false, error: { code: 'bad_request', message: 'Invalid request' } }, 400)
      }
      const value = await service.run(body.payload.action)
      return reply(rpcId, { ok: true, value })
    },
  }
}

function runtimeFacts() {
  return {
    desktop: isDesktopRuntime({
      versions: process.versions,
      env: process.env,
      execPath: process.execPath,
      send: process.send,
    }),
    appExe: process.execPath,
    mainPid: process.ppid,
    hostPid: process.pid,
  }
}

export const inject = ['connection']

export function apply(ctx, config) {
  const logFile = powerLogFile(config)
  const facts = runtimeFacts()
  try {
    mkdirSync(dirname(logFile), { recursive: true })
    appendFileSync(logFile, `${localStamp()} [power] host ready: desktop=${facts.desktop} main=${facts.mainPid} host=${facts.hostPid} route=${ROUTE_PATH}\n`, 'utf8')
  } catch {
    // A read-only install must not stop the button from working.
  }
  console.log(`[${NS}] power route ${ROUTE_PATH}, log ${logFile}`)
  ctx.effect(() => ctx.connection.fetch.register(createRoute(createPowerService({
    runtime: runtimeFacts,
    logFile,
  }))), 'Power button route')
}
