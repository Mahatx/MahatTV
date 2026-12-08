const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

if (process.platform !== 'win32') {
  console.error('Este script de atalho .lnk é destinado ao Windows.');
  process.exit(1);
}

const ROOT = path.resolve(__dirname, '..');
const VBS_LAUNCHER = path.join(ROOT, 'scripts', 'launch-mahattv.vbs');
const ICON_PATH = path.join(ROOT, 'apps', 'desktop', 'build', 'icon.ico');

if (!fs.existsSync(VBS_LAUNCHER)) {
  console.error('Launcher não encontrado:', VBS_LAUNCHER);
  process.exit(1);
}

const escPs = (s) => String(s).replace(/'/g, "''");

const psScript = `
$ErrorActionPreference = 'Stop'
$desktop = [Environment]::GetFolderPath('Desktop')
$lnkPath = Join-Path $desktop 'MahatTV.lnk'
$wsh = New-Object -ComObject WScript.Shell
$sc = $wsh.CreateShortcut($lnkPath)
$sc.TargetPath = "$env:SystemRoot\\System32\\wscript.exe"
$sc.Arguments = '"${escPs(VBS_LAUNCHER)}"'
$sc.WorkingDirectory = '${escPs(ROOT)}'
$sc.Description = 'MahatTV - Glass Stream Player (Sempre Atualizado)'
if (Test-Path '${escPs(ICON_PATH)}') {
  $sc.IconLocation = '${escPs(ICON_PATH)},0'
}
$sc.Save()
Write-Output "SHORTCUT_CREATED=$lnkPath"
`;

const res = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript], {
  encoding: 'utf8',
  stdio: 'pipe'
});

if (res.status !== 0) {
  console.error(res.stderr || res.stdout || 'Falha ao criar atalho.');
  process.exit(res.status || 1);
}

console.log(res.stdout.trim());
