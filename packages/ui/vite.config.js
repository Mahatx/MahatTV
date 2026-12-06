const fs = require('fs');
const path = require('path');
const { defineConfig } = require('vite');

function loadAppVersion() {
  try {
    const versionFile = path.resolve(__dirname, '..', '..', 'version.json');
    if (fs.existsSync(versionFile)) {
      const data = JSON.parse(fs.readFileSync(versionFile, 'utf8'));
      return {
        version: String(data.version || '2.2.0'),
        build: Number(data.build || 1)
      };
    }
  } catch {
    // Fallback
  }
  return { version: '2.2.0', build: 1 };
}

const appVer = loadAppVersion();

module.exports = defineConfig({
  root: __dirname,
  base: './',
  publicDir: path.resolve(__dirname, 'public'),
  define: {
    __APP_VERSION__: JSON.stringify(appVer.version),
    __APP_BUILD__: JSON.stringify(appVer.build)
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true
      }
    }
  },
  build: {
    outDir: path.resolve(__dirname, 'dist'),
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-hls': ['hls.js'],
          'vendor-mpegts': ['mpegts.js']
        }
      }
    }
  }
});
