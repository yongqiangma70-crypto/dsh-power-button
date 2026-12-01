# @local/dsh-power-button

Sidebar-foot power button that quits the whole desktop app (tray included) and starts it again.
Windows / DeepSeek Harness desktop app only.

## Install

Install this folder as a bundle in the running profile (the agent-facing `plugin_manager` tool:
`install_bundle` with target `link:<absolute path to this folder>`), then enable it if the profile
keeps plugins disabled by default. A local `link:` install is what this bundle is developed against:
the Host half and the Client half are both served straight from the folder, so editing `client.js`
and toggling the plugin is enough to pick up UI changes.

## Layout

```
index.js            Host half: RPC route + helper launcher
client.js           Client half: the button, the popover, the pill mounting
power-helper.ps1    the worker (and the -Launcher stage)
power-launch.vbs    hidden runner (GUI subsystem, no console)
cordis.patch.yml    bundle entry inserted into the profile
locale/             zh/en strings, including the plugin-manager metadata
test/               node --test suite + two manual PowerShell scripts
```

## Why a helper process is involved

The Client cannot stop the app: Electron's main process exposes no quit/relaunch bridge to the
renderer, and the Host process has no handle on the Electron `app` object. The Host half therefore
starts a PowerShell helper that:

1. waits 1.5 s so the HTTP reply reaches the Client,
2. stops the Electron **main** process by PID (never `/IM ... /T /F`, which would also kill the Host
   before it can flush session state),
3. waits up to 20 s for this Host process to exit — the Desktop Host runs its graceful shutdown when
   the IPC channel disconnects — and only force-kills it if it lingers (prevents a port clash on relaunch),
4. for `restart`, starts the app executable again.

Every step is appended to `logs/dsh-power-button.log` next to this bundle (a
linked local install writes into the linked folder), so the log never lands on
the system drive unless the bundle lives there. Point it elsewhere with `config.logFile` (absolute, or relative to the
bundle) in the profile patch entry.

## Pieces

- `index.js` — Host RPC route `POST /api/dsh-power/restart` (`action`: `status` | `restart` | `quit`),
  desktop detection (`versions.electron` + `ELECTRON_RUN_AS_NODE=1` + IPC `process.send` + `.exe` image),
  plain (non-detached) child spawn — see the note below.
- `client.js` — plain-DOM button docked into the `[data-dshm-footer-group]` pill drawn by
  `dsh-mobile-plugin`, so the sidebar foot shows one box: power · phone · monitor. The pill's owner
  keeps its own DOM order (phone first, monitor last) and re-applies it on every mutation, so the
  button claims the visual front with CSS `order:-1` instead of re-ordering children — that would make
  the two observers fight at frame rate. It falls back to the
  settings row when that pill is absent and re-attaches through a `MutationObserver` whenever the shell
  rebuilds the row. The confirmation popover offers "Quit and restart" / "Quit only" / "Cancel".
- `power-helper.ps1` — the helper described above (`-DryRun` prints the plan without killing).
- `power-launch.vbs` — hidden runner used by the launcher (see "Why the worker goes through wscript").

### Why the worker is created through WMI

The Host kills the processes it spawned when it shuts down, so a plain child died together with the
Host right after it stopped the Electron main process (measured: the log stopped after
`terminating main process`). The Host therefore only starts a short-lived **launcher**
(`power-helper.ps1 -Launcher`), and the launcher asks WMI to create the real worker
(`Invoke-CimMethod Win32_Process Create`, fallback `[wmiclass]'Win32_Process'.Create`). The worker's
parent is `WmiPrvSE.exe`, not the Host, so the shutdown cannot take it down with the rest of the tree.

### Why the worker goes through wscript

A WMI-created console program gets its console window before `-WindowStyle Hidden` can hide it, so a
black window flashed on every restart. The launcher therefore WMI-creates `wscript.exe` (a GUI program
with no console of its own) with `power-launch.vbs`, and that script starts the worker through
`WshShell.Run(..., 0, False)` — window style 0 means the console is created already hidden. The worker
command line travels in a UTF-16 temp file so paths with spaces or non-ASCII characters survive.
Without `wscript.exe` (or the script) the launcher falls back to starting the worker directly.

### Why the launcher is not spawned with `detached: true`

On Windows Node's `detached` maps to `DETACHED_PROCESS`, which creates the child without a console.
A console host such as `powershell.exe` then exits immediately without running its `-File` script
(measured: exit code 0, no output, nothing logged). A plain child keeps running after the Host exits —
Windows does not terminate children when a parent exits — so `detached` buys nothing here.

The fallback force-kill uses `taskkill /PID <host> /F` **without** `/T`: the helper is a child of the
Host, so a tree kill would take the helper down before it can relaunch the app.

## Tests

```sh
node --test        # from the bundle root
```

## Limits

- Desktop app only. On `dsh web` the popover explains that the UI cannot restart the process.
- Running tasks and unsaved sessions are interrupted; the app's own quit confirmation is bypassed.
