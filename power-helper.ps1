# Restarts the DeepSeek Harness desktop app: quits it completely (window, tray,
# renderer, and the Host backend) and, unless -QuitOnly is given, starts it again.
#
# Two roles in one file:
#   * -Launcher  : a short-lived child of the Host. It does NOT kill anything; it
#                  asks WMI to create the real worker (Win32_Process.Create), so
#                  the worker's parent is WmiPrvSE and the Host's shutdown cannot
#                  take it down with the rest of its process tree.
#   * (default)  : the worker. It waits, stops the Electron main process, waits
#                  for the Host to exit, then starts the app again.
# Every step is appended to -LogFile so a failed restart can be diagnosed.
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][int]$MainPid,
  [Parameter(Mandatory = $true)][int]$HostPid,
  [Parameter(Mandatory = $true)][string]$AppExe,
  [Parameter(Mandatory = $true)][string]$LogFile,
  [int]$DelayMs = 1500,
  [int]$WaitMs = 20000,
  [switch]$QuitOnly,
  [switch]$DryRun,
  [switch]$Launcher
)

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

function Write-PowerLog([string]$Message) {
  try {
    $directory = Split-Path -Parent $LogFile
    if (-not (Test-Path -LiteralPath $directory)) {
      New-Item -ItemType Directory -Path $directory -Force | Out-Null
    }
    $stamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss.fff')
    Add-Content -LiteralPath $LogFile -Value "$stamp [power] $Message" -Encoding UTF8
  } catch { }
}

function Get-LiveProcess([int]$ProcessId) {
  try { return Get-Process -Id $ProcessId -ErrorAction Stop } catch { return $null }
}

function Get-ProcessImagePath($Process) {
  if ($Process -eq $null) { return $null }
  try {
    $path = $Process.Path
    if ($path) { return [string]$path }
  } catch { }
  return $null
}

# ---------------------------------------------------------------------------
# Launcher role: hand the real work to a WMI-created process.
# ---------------------------------------------------------------------------
if ($Launcher) {
  Write-PowerLog "launcher start: main=$MainPid host=$HostPid exe=$AppExe quitOnly=$($QuitOnly.IsPresent) dryRun=$($DryRun.IsPresent)"

  function Quote-Argument([string]$Value) {
    if ($Value -match '[\s"]') { return '"' + ($Value -replace '"', '\"') + '"' }
    return $Value
  }

  $powerShellExe = Join-Path $PSHOME 'powershell.exe'
  if (-not (Test-Path -LiteralPath $powerShellExe)) {
    try { $powerShellExe = (Get-Process -Id $PID).Path } catch { $powerShellExe = 'powershell.exe' }
  }

  $child = @(
    (Quote-Argument $powerShellExe),
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
    '-File', (Quote-Argument $PSCommandPath),
    '-MainPid', "$MainPid",
    '-HostPid', "$HostPid",
    '-AppExe', (Quote-Argument $AppExe),
    '-LogFile', (Quote-Argument $LogFile),
    '-DelayMs', "$DelayMs",
    '-WaitMs', "$WaitMs"
  )
  if ($QuitOnly) { $child += '-QuitOnly' }
  if ($DryRun) { $child += '-DryRun' }
  $commandLine = $child -join ' '
  Write-PowerLog "launcher: worker command line: $commandLine"

  # Route the worker through wscript.exe. A WMI-created console program gets its
  # console window before -WindowStyle Hidden can hide it, which flashes black.
  # wscript is a GUI program (no console of its own) and starts the worker with
  # the console created hidden. The worker command line travels in a UTF-16 temp
  # file so spaces and non-ASCII characters in paths survive untouched.
  $launchLine = $commandLine
  $vbs = Join-Path $PSScriptRoot 'power-launch.vbs'
  $wscriptExe = Join-Path $env:SystemRoot 'System32\wscript.exe'
  if ((Test-Path -LiteralPath $vbs) -and (Test-Path -LiteralPath $wscriptExe)) {
    try {
      $tempDir = $env:TEMP
      if (-not $tempDir) { $tempDir = [System.IO.Path]::GetTempPath() }
      $cmdFile = Join-Path $tempDir ("dsh-power-" + [guid]::NewGuid().ToString('N') + ".cmdline")
      Set-Content -LiteralPath $cmdFile -Value $commandLine -Encoding Unicode -NoNewline
      $launchLine = (Quote-Argument $wscriptExe) + ' //B //NoLogo ' + (Quote-Argument $vbs) + ' ' + (Quote-Argument $cmdFile)
      Write-PowerLog "launcher: hidden runner: $launchLine"
    } catch {
      Write-PowerLog "launcher: could not prepare the hidden runner: $($_.Exception.Message)"
      $launchLine = $commandLine
    }
  } else {
    Write-PowerLog "launcher: wscript wrapper unavailable, starting the worker directly"
  }

  Write-PowerLog "launcher: creating worker via WMI: $launchLine"

  $createdPid = $null
  try {
    $result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $launchLine }
    if ($result.ReturnValue -eq 0) { $createdPid = $result.ProcessId }
    else { Write-PowerLog "launcher: WMI Win32_Process.Create returned $($result.ReturnValue)" }
  } catch {
    Write-PowerLog "launcher: WMI call failed: $($_.Exception.Message)"
  }

  if (-not $createdPid) {
    try {
      $fallback = ([wmiclass]'Win32_Process').Create($launchLine)
      if ($fallback.ReturnValue -eq 0) { $createdPid = $fallback.ProcessId }
      else { Write-PowerLog "launcher: wmiclass Create returned $($fallback.ReturnValue)" }
    } catch {
      Write-PowerLog "launcher: wmiclass Create failed: $($_.Exception.Message)"
    }
  }

  if (-not $createdPid) {
    Write-PowerLog "launcher: could not create the worker process"
    exit 7
  }

  Write-PowerLog "launcher: worker pid $createdPid"
  exit 0
}

Write-PowerLog "helper start: main=$MainPid host=$HostPid exe=$AppExe quitOnly=$($QuitOnly.IsPresent) dryRun=$($DryRun.IsPresent) delay=$DelayMs wait=$WaitMs"

if (-not (Test-Path -LiteralPath $AppExe)) {
  Write-PowerLog "abort: app executable not found: $AppExe"
  exit 2
}

$main = Get-LiveProcess $MainPid
if ($main -eq $null) {
  Write-PowerLog "abort: main process $MainPid is not running"
  exit 3
}

# Guard against a recycled PID: never kill a process that is not the app shell.
$mainPath = Get-ProcessImagePath $main
$exeName = [System.IO.Path]::GetFileNameWithoutExtension($AppExe)
if ($mainPath) {
  if (-not [string]::Equals($mainPath, $AppExe, [System.StringComparison]::OrdinalIgnoreCase)) {
    Write-PowerLog "abort: process $MainPid is '$mainPath', not '$AppExe'"
    exit 4
  }
} elseif ($main.ProcessName -ne $exeName) {
  Write-PowerLog "abort: process $MainPid is '$($main.ProcessName)', not '$exeName'"
  exit 5
} else {
  Write-PowerLog "warning: image path unavailable, matched by process name '$exeName'"
}

Start-Sleep -Milliseconds ([Math]::Max(0, $DelayMs))

if ($DryRun) {
  Write-PowerLog "dry run: would terminate main $MainPid, wait for host $HostPid, then $(if ($QuitOnly) { 'stay closed' } else { "start $AppExe" })"
  exit 0
}

Write-PowerLog "terminating main process $MainPid"
try {
  Stop-Process -Id $MainPid -Force -ErrorAction Stop
} catch {
  Write-PowerLog "warning: Stop-Process $MainPid failed: $($_.Exception.Message)"
}

# The Host loses its IPC channel when the main process dies and shuts itself
# down (flushing session state). Give it time, then force the process tree.
$deadline = (Get-Date).AddMilliseconds([Math]::Max(1000, $WaitMs))
while ((Get-LiveProcess $HostPid) -ne $null -and (Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 250
}

if ((Get-LiveProcess $HostPid) -ne $null) {
  # No /T: this helper is a child of the Host, so a tree kill would take the
  # helper down before it can relaunch the app. /F on the Host PID is enough.
  Write-PowerLog "host $HostPid still running after $WaitMs ms; terminating it"
  try { & taskkill.exe /PID $HostPid /F 2>&1 | ForEach-Object { Write-PowerLog "taskkill: $_" } } catch {
    Write-PowerLog "warning: taskkill failed: $($_.Exception.Message)"
  }
} else {
  Write-PowerLog "host $HostPid exited gracefully"
}

if ($QuitOnly) {
  Write-PowerLog "done: quit only"
  exit 0
}

# Let the port and profile locks settle before starting a fresh instance.
Start-Sleep -Milliseconds 400

try {
  $started = Start-Process -FilePath $AppExe -WorkingDirectory (Split-Path -Parent $AppExe) -PassThru
  Write-PowerLog "started: pid $($started.Id) from $AppExe"
  exit 0
} catch {
  Write-PowerLog "error: could not start $AppExe : $($_.Exception.Message)"
  exit 6
}
