Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
pythonw = fso.BuildPath(baseDir, ".venv\Scripts\pythonw.exe")
serverScript = fso.BuildPath(baseDir, "server.py")
shell.CurrentDirectory = baseDir
shell.Run """" & pythonw & """ """ & serverScript & """", 0, False
