# Control test: WMI-created PowerShell worker WITHOUT the wscript wrapper.
# Confirms the black console window the wrapper is supposed to remove.
$plugin = Split-Path -Parent $PSScriptRoot
$log = Join-Path $plugin 'logs\test-control.log'
Remove-Item -LiteralPath $log -ErrorAction SilentlyContinue

$sleepVbs = Join-Path $env:TEMP 'dsh-power-sleep.vbs'
Set-Content -LiteralPath $sleepVbs -Value 'WScript.Sleep 120000' -Encoding ASCII
$main = Start-Process wscript.exe -ArgumentList ('"' + $sleepVbs + '"') -PassThru
$hostDummy = Start-Process wscript.exe -ArgumentList ('"' + $sleepVbs + '"') -PassThru

$cmdLine = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "' +
  (Join-Path $plugin 'power-helper.ps1') + '" -MainPid ' + $main.Id + ' -HostPid ' + $hostDummy.Id +
  ' -AppExe C:\Windows\System32\wscript.exe -LogFile "' + $log + '" -DelayMs 20000 -WaitMs 2000 -QuitOnly -DryRun'
$null = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmdLine }

Start-Sleep -Seconds 3
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public class WinEnum2 {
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
      var c = cls.ToString();
      if (t.IndexOf("power-helper", StringComparison.OrdinalIgnoreCase) >= 0 || c == "ConsoleWindowClass") {
        if (t.IndexOf("power-helper", StringComparison.OrdinalIgnoreCase) >= 0) {
          sb.AppendLine("window: class=" + c + " visible=" + IsWindowVisible(hwnd) + " title=[" + t.Substring(0, Math.Min(80, t.Length)) + "]");
        }
      }
      return true;
    }, IntPtr.Zero);
    return sb.ToString();
  }
}
'@
$found = [WinEnum2]::Dump()
if ($found) { Write-Host $found } else { Write-Host 'worker console window: none found' }
Write-Host '--- log ---'
if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log | ForEach-Object { Write-Host $_ } } else { Write-Host '(no log yet)' }

Stop-Process -Id $main.Id, $hostDummy.Id -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $sleepVbs -ErrorAction SilentlyContinue
