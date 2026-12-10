import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const esmEntry = pathToFileURL(resolve('dist/esm/index.js')).href;
const esm = await import(esmEntry);

assert.equal(typeof esm.AkinatorClient, 'function', 'ESM must export AkinatorClient');
assert.ok(esm.Answers, 'ESM must export Answers');

// Exercising _init() proves the lazy got-scraping load works, not just entry-point loading.
const esmClient = new esm.AkinatorClient({ language: 'en' });
await esmClient._init();
assert.equal(typeof esmClient._got, 'function', 'ESM client must load got-scraping');

const require = createRequire(import.meta.url);
const cjs = require('../dist/cjs/index.js');

assert.equal(typeof cjs.AkinatorClient, 'function', 'CommonJS must export AkinatorClient');
assert.ok(cjs.Answers, 'CommonJS must export Answers');

const cjsClient = new cjs.AkinatorClient({ language: 'en' });
await cjsClient._init();
assert.equal(typeof cjsClient._got, 'function', 'CommonJS client must load got-scraping');

console.log('ESM and CommonJS entry points loaded successfully.');
