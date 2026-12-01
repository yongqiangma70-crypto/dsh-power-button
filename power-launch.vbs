' Hidden runner for the DeepSeek Harness power button.
'
' WMI (Win32_Process.Create) is the only way the worker survives the Host's
' shutdown, but a WMI-created console program gets a console window first and
' hides it afterwards - on Windows that shows up as a black window flashing for
' a moment. wscript.exe is a GUI program, so it needs no console at all; running
' the worker from here with window style 0 (hidden) means the console is created
' already hidden and nothing flashes.
'
' Argument 1: path to a temporary file that holds the worker command line
'             (written as UTF-16 LE, so non-ASCII paths survive).
Option Explicit

Dim fso, shell, cmdFile, stream, cmdLine

If WScript.Arguments.Count < 1 Then WScript.Quit 2

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

cmdFile = WScript.Arguments(0)
If Not fso.FileExists(cmdFile) Then WScript.Quit 3

Set stream = fso.OpenTextFile(cmdFile, 1, False, -1)
cmdLine = stream.ReadAll
stream.Close
fso.DeleteFile cmdFile, True

If Len(Trim(cmdLine)) = 0 Then WScript.Quit 4

' 0 = hidden window, False = do not wait for the worker.
shell.Run cmdLine, 0, False
