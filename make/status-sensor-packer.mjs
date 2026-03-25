/**
 * scripts/build.mjs
 * Builds pack/ bundles using esbuild.
 *
 * Outputs:
 *   pack/status-sensor.min.js        — IIFE, browser, driver + client bundled
 *   pack/status-sensor.esm.min.js    — ESM,  browser, driver + client bundled
 *   pack/status-sensor.server.cjs    — CJS,  Node.js, driver + server bundled
 */

import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';

await mkdir('dist', { recursive: true });

const shared = {
  bundle    : true,
  minify    : true,
  sourcemap : false,
  target    : ['es2020'],
};

// IIFE — drop into any HTML page via <script src>
await build({
  ...shared,
  entryPoints : ['code/sensor.client.mjs'],
  outfile     : 'pack/status-sensor.min.js',
  format      : 'iife',
  globalName  : 'StatusSensor',
  footer      : { js: 'globalThis.Widget = globalThis.Widget ?? {}; globalThis.Widget["status-sensor"] = StatusSensor.StatusSensorClient;' },
});

// ESM — for import maps, CDN, or bundlers
await build({
  ...shared,
  entryPoints : ['code/sensor.client.mjs'],
  outfile     : 'pack/status-sensor.esm.min.js',
  format      : 'esm',
});

// CJS — Node.js require() compat
await build({
  ...shared,
  entryPoints : ['code/sensor.server.mjs'],
  outfile     : 'pack/status-sensor.server.cjs',
  format      : 'cjs',
  platform    : 'node',
});

console.log('✓ pack/ built');
console.log('  pack/status-sensor.min.js       (IIFE browser)');
console.log('  pack/status-sensor.esm.min.js   (ESM  browser)');
console.log('  pack/status-sensor.server.cjs   (CJS  Node.js)');
