import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';

const extDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(extDir, 'dist');

// 1. Build React popup + copy public/manifest.json into dist/
await build({
  root: extDir,
  base: './',
  plugins: [react()],
  logLevel: 'warn',
  build: {
    outDir: distDir,
    emptyOutDir: true,
    rollupOptions: {
      input: {
        popup: path.join(extDir, 'popup.html'),
      },
      output: {
        entryFileNames: 'assets/[name].js',
        chunkFileNames: 'assets/[name].js',
        assetFileNames: 'assets/[name][extname]',
      },
    },
  },
});

// 2. Bundle background.js (ESM for MV3 background script)
await build({
  root: extDir,
  configFile: false,
  publicDir: false,
  logLevel: 'warn',
  build: {
    outDir: distDir,
    emptyOutDir: false,
    lib: {
      entry: path.join(extDir, 'src/background/index.ts'),
      formats: ['es'],
      fileName: () => 'background.js',
    },
  },
});

// 3. Bundle content.js (IIFE for Firefox content script)
await build({
  root: extDir,
  configFile: false,
  publicDir: false,
  logLevel: 'warn',
  build: {
    outDir: distDir,
    emptyOutDir: false,
    lib: {
      entry: path.join(extDir, 'src/content/discordAuthBridge.ts'),
      name: 'AdstraticaDiscordContentBridge',
      formats: ['iife'],
      fileName: () => 'content.js',
    },
  },
});

// Verify manifest.json is present in dist and apply optional update_url / version overrides
const manifestOut = path.join(distDir, 'manifest.json');
if (!fs.existsSync(manifestOut)) {
  fs.copyFileSync(path.join(extDir, 'public/manifest.json'), manifestOut);
}
if (process.env.ADSTRATICA_EXTENSION_UPDATE_URL || process.env.ADSTRATICA_RELEASE_VERSION) {
  const manifestObj = JSON.parse(fs.readFileSync(manifestOut, 'utf8'));
  if (process.env.ADSTRATICA_RELEASE_VERSION) {
    manifestObj.version = process.env.ADSTRATICA_RELEASE_VERSION;
  }
  if (process.env.ADSTRATICA_EXTENSION_UPDATE_URL) {
    manifestObj.browser_specific_settings = manifestObj.browser_specific_settings || {};
    manifestObj.browser_specific_settings.gecko = manifestObj.browser_specific_settings.gecko || {};
    manifestObj.browser_specific_settings.gecko.update_url =
      process.env.ADSTRATICA_EXTENSION_UPDATE_URL;
  }
  fs.writeFileSync(manifestOut, `${JSON.stringify(manifestObj, null, 2)}\n`, 'utf8');
}

console.log('Firefox WebExtension built cleanly into', distDir);
