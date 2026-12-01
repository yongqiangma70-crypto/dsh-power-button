# Verifies the launcher chain: launcher -> wscript (GUI) -> hidden worker.
# Uses dummy processes and -DryRun so nothing real is terminated.
$plugin = Split-Path -Parent $PSScriptRoot
$log = Join-Path $plugin 'logs\test-launch.log'
Remove-Item -LiteralPath $log -ErrorAction SilentlyContinue

$sleepVbs = Join-Path $env:TEMP 'dsh-power-sleep.vbs'
Set-Content -LiteralPath $sleepVbs -Value 'WScript.Sleep 120000' -Encoding ASCII

$main = Start-Process wscript.exe -ArgumentList ('"' + $sleepVbs + '"') -PassThru
$hostDummy = Start-Process wscript.exe -ArgumentList ('"' + $sleepVbs + '"') -PassThru
Write-Host "dummy main=$($main.Id) host=$($hostDummy.Id)"

$startArgs = @(
  '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $plugin 'power-helper.ps1'),
  '-MainPid', $main.Id, '-HostPid', $hostDummy.Id,
  '-AppExe', (Join-Path $env:SystemRoot 'System32\wscript.exe'),
  '-LogFile', $log, '-DelayMs', '15000', '-WaitMs', '2000', '-QuitOnly', '-Launcher', '-DryRun'
)
& (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') @startArgs
Write-Host "launcher exit=$LASTEXITCODE"

Start-Sleep -Seconds 4
Write-Host '--- log ---'
if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log | ForEach-Object { Write-Host $_ } } else { Write-Host '(no log)' }

Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public class WinEnum {
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassNameW(IntPtr hWnd, StringBuilder text, int count);
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  public static string Dump() {
    var sb = new StringBuilder();
    EnumWindows((hwnd, l) => {
      var title = new StringBuilder(512); GetWindowTextW(hwnd, title, 512);
      var cls = new StringBuilder(256); GetClassNameW(hwnd, cls, 256);
      var t = title.ToString();
      if (cls.ToString() == "ConsoleWindowClass" && t.IndexOf("power-helper", StringComparison.OrdinalIgnoreCase) >= 0) {
        sb.AppendLine("console window: visible=" + IsWindowVisible(hwnd) + " title=[" + t + "]");
      }
      return true;
    }, IntPtr.Zero);
    return sb.ToString();
  }
}
'@
$found = [WinEnum]::Dump()
if ($found) { Write-Host $found } else { Write-Host 'console windows for the worker: none found' }

# Leftover temp command-line files mean wscript never consumed them.
$leftover = Get-ChildItem -Path $env:TEMP -Filter 'dsh-power-*.cmdline' -ErrorAction SilentlyContinue
Write-Host ('leftover cmdline files: ' + $(if ($leftover) { ($leftover | Measure-Object).Count } else { 0 }))

Stop-Process -Id $main.Id, $hostDummy.Id -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $sleepVbs -ErrorAction SilentlyContinue
