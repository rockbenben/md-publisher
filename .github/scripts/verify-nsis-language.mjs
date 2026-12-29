import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';

// Enforce the exact sequence and a literal boolean, not a scalar/string or a
// truthy yq result. This is the configuration used by electron-builder.
const file = process.argv[2] ?? 'electron-builder.yml';
const nsis = load(readFileSync(file, 'utf8'))?.nsis;
assert.deepEqual(nsis?.installerLanguages, ['en_US'], 'NSIS installerLanguages must be exactly [en_US]');
assert.equal(nsis?.displayLanguageSelector, false, 'NSIS displayLanguageSelector must be false');
console.log('English-only NSIS installer configuration verified');
