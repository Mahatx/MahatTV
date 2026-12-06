const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const VERSION_FILE = path.join(ROOT, 'version.json');
const PACKAGE_JSON_FILE = path.join(ROOT, 'package.json');
const ANDROID_GRADLE_FILE = path.join(ROOT, 'apps', 'mobile', 'android', 'app', 'build.gradle');

function readVersionInfo() {
  if (!fs.existsSync(VERSION_FILE)) {
    const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_FILE, 'utf8'));
    return {
      version: pkg.version || '2.2.0',
      build: 1,
      updatedAt: new Date().toISOString()
    };
  }
  const parsed = JSON.parse(fs.readFileSync(VERSION_FILE, 'utf8'));
  return {
    version: String(parsed.version || '2.2.0'),
    build: Number.isInteger(parsed.build) ? parsed.build : parseInt(parsed.build || '0', 10) || 0,
    updatedAt: parsed.updatedAt || new Date().toISOString()
  };
}

function bumpSemver(versionStr, kind) {
  const parts = String(versionStr || '2.2.0')
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  while (parts.length < 3) parts.push(0);
  let [major, minor, patch] = parts;

  if (kind === 'major') {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (kind === 'minor') {
    minor += 1;
    patch = 0;
  } else if (kind === 'patch' || kind === 'bump') {
    patch += 1;
  }
  return `${major}.${minor}.${patch}`;
}

function syncVersionFiles(info) {
  // 1. version.json
  fs.writeFileSync(VERSION_FILE, JSON.stringify(info, null, 2) + '\n', 'utf8');

  // 2. package.json
  if (fs.existsSync(PACKAGE_JSON_FILE)) {
    const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_FILE, 'utf8'));
    if (pkg.version !== info.version) {
      pkg.version = info.version;
      fs.writeFileSync(PACKAGE_JSON_FILE, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
    }
  }

  // 3. apps/mobile/android/app/build.gradle (versionCode e versionName)
  if (fs.existsSync(ANDROID_GRADLE_FILE)) {
    let gradle = fs.readFileSync(ANDROID_GRADLE_FILE, 'utf8');
    const codeVal = Math.max(1, info.build);
    gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${codeVal}`);
    gradle = gradle.replace(/versionName\s+"[^"]*"/, `versionName "${info.version}"`);
    fs.writeFileSync(ANDROID_GRADLE_FILE, gradle, 'utf8');
  }
}

function getApkFileName(info) {
  const b = Math.max(1, info.build);
  return `MahatTV-v${info.version}-b${b}.apk`;
}

if (require.main === module) {
  const cmd = (process.argv[2] || 'show').toLowerCase();
  const info = readVersionInfo();

  if (cmd === 'show') {
    console.log(`MahatTV v${info.version} (build #${info.build}) -> ${getApkFileName(info)}`);
    process.exit(0);
  }

  if (cmd === 'sync') {
    if (info.build < 1) info.build = 1;
    syncVersionFiles(info);
    console.log(`[Version] Sincronizado: v${info.version} (build #${info.build})`);
    process.exit(0);
  }

  if (cmd === 'bump' || cmd === 'patch' || cmd === 'minor' || cmd === 'major' || cmd === 'build') {
    const nextVersion = cmd === 'build' ? info.version : bumpSemver(info.version, cmd);
    const nextInfo = {
      version: nextVersion,
      build: Math.max(0, info.build) + 1,
      updatedAt: new Date().toISOString()
    };
    syncVersionFiles(nextInfo);
    console.log(`[Version] Atualizado: v${info.version} (#${info.build}) -> v${nextInfo.version} (#${nextInfo.build})`);
    console.log(`[Version] APK: ${getApkFileName(nextInfo)}`);
    process.exit(0);
  }

  console.error(`Comando desconhecido: ${cmd}. Use: show | sync | patch | minor | major | build`);
  process.exit(1);
}

module.exports = {
  readVersionInfo,
  syncVersionFiles,
  getApkFileName
};
