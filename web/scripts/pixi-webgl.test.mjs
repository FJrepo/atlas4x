import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('WebGL scene imports match the reviewed Pixi installation', async () => {
  const { version } = JSON.parse(
    readFileSync(new URL('../node_modules/pixi.js/package.json', import.meta.url)),
  );
  assert.equal(
    version,
    '8.23.0',
    'Review pixi-webgl.mjs paths, scene registrations and CSP rendering before accepting a new Pixi version.',
  );
  const facade = await import('../pixi-webgl.mjs');
  const pixi = await import('pixi.js');
  for (const [name, implementation] of Object.entries(facade)) {
    assert.equal(implementation, pixi[name], 'Unexpected Pixi constructor or constant: ' + name);
  }
});
