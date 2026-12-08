Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
repoRoot = fso.GetParentFolderName(scriptDir)
shell.CurrentDirectory = repoRoot

' Executa o launcher com auto-build inteligente sem abrir janela preta de terminal
cmd = "node.exe """ & repoRoot & "\scripts\desktop.js"" --silent"
shell.Run cmd, 0, False
