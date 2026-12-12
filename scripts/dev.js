#!/usr/bin/env node
/**
 * Development launcher: runs the GUI against a local checkout of uart.js
 * instead of the @dhaval/uart.js package installed from npm.
 *
 * Usage:
 *   npm run dev                          # uses ../uart.js
 *   UART_JS_PATH=/path/to/uart.js npm run dev
 *
 * The library is rebuilt (tsc) before every launch, so after editing uart.js
 * just close the app and run `npm run dev` again.
 */

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const appPath = path.join(__dirname, '..');
const libPath = path.resolve(appPath, process.env.UART_JS_PATH || '../uart.js');

if (!fs.existsSync(path.join(libPath, 'package.json'))) {
  console.error(`[dev] uart.js not found at ${libPath}. Set UART_JS_PATH to your checkout.`);
  process.exit(1);
}
if (!fs.existsSync(path.join(libPath, 'node_modules'))) {
  console.error(`[dev] Run "npm install" in ${libPath} first.`);
  process.exit(1);
}

console.log(`[dev] Building uart.js at ${libPath} ...`);
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const build = spawnSync(npm, ['run', 'build'], { cwd: libPath, stdio: 'inherit', shell: process.platform === 'win32' });
if (build.status !== 0) {
  console.error('[dev] uart.js build failed.');
  process.exit(build.status ?? 1);
}

console.log('[dev] Starting Electron with the local uart.js ...');
const electronPath = require('electron');
const child = spawn(electronPath, [appPath, '--no-sandbox'], {
  stdio: 'inherit',
  env: { ...process.env, UART_JS_PATH: libPath },
});
child.on('close', (code) => process.exit(code ?? 0));
