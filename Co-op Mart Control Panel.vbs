Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
appDir = fso.GetParentFolderName(WScript.ScriptFullName)
exePath = fso.BuildPath(appDir, "Co-op Mart Control Panel.exe")
If fso.FileExists(exePath) Then
  shell.Run """" & exePath & """", 1, False
Else
  batPath = fso.BuildPath(appDir, "Co-op Mart Control Panel.bat")
  shell.Run """" & batPath & """", 0, False
End If
