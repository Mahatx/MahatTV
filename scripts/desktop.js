const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const UI_DIR = path.join(ROOT, 'packages', 'ui');
const DIST_INDEX = path.join(UI_DIR, 'dist', 'index.html');
const electronBinary = require('electron');

function getLatestMtimeMs(targetPath) {
  if (!fs.existsSync(targetPath)) return 0;
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) return stat.mtimeMs;
  if (!stat.isDirectory()) return 0;

  let latest = stat.mtimeMs;
  for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
    const full = path.join(targetPath, entry.name);
    const t = entry.isDirectory() ? getLatestMtimeMs(full) : fs.statSync(full).mtimeMs;
    if (t > latest) latest = t;
  }
  return latest;
}

function needsUiBuild() {
  if (process.argv.includes('--no-build')) return false;
  if (process.argv.includes('--force-build')) return true;
  if (!fs.existsSync(DIST_INDEX)) return true;

  const distMtime = fs.statSync(DIST_INDEX).mtimeMs;
  const watchPaths = [
    path.join(UI_DIR, 'src'),
    path.join(UI_DIR, 'index.html'),
    path.join(UI_DIR, 'vite.config.js'),
    path.join(ROOT, 'version.json')
  ];

  for (const p of watchPaths) {
    if (getLatestMtimeMs(p) > distMtime) return true;
  }
  return false;
}

const silent = process.argv.includes('--silent');
const env = { ...process.env };
// Evita conflito quando executado dentro de terminais integrados de IDEs baseadas em Electron
delete env.ELECTRON_RUN_AS_NODE;

if (needsUiBuild()) {
  if (!silent) {
    console.log('[MahatTV Desktop] Alterações detectadas na UI — compilando automaticamente...');
  }
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const buildRes = spawnSync(npmCmd, ['run', 'build:ui'], {
    cwd: ROOT,
    env,
    stdio: silent ? 'ignore' : 'inherit',
    windowsHide: true,
    shell: process.platform === 'win32'
  });
  if (buildRes.status !== 0) {
    process.exit(buildRes.status || 1);
  }
}

const child = spawn(electronBinary, ['.'], {
  cwd: ROOT,
  env,
  stdio: silent ? 'ignore' : 'inherit',
  detached: silent,
  windowsHide: false
});

if (silent) {
  child.unref();
  process.exit(0);
}

child.on('exit', (code) => {
  process.exit(code || 0);
});
