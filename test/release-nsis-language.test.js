import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const gate = fileURLToPath(new URL('../.github/scripts/verify-nsis-language.mjs', import.meta.url));
const realConfig = fileURLToPath(new URL('../electron-builder.yml', import.meta.url));
const check = file => spawnSync(process.execPath, [gate, file], { encoding: 'utf8' });

test('the release gate accepts the checked-in English-only NSIS configuration', () => {
  const result = check(realConfig);
  assert.equal(result.status, 0, result.stderr);
});

const cases = [
  ['non-English', 'installerLanguages: [zh_CN]\n  displayLanguageSelector: false'],
  ['multiple languages', 'installerLanguages: [en_US, zh_CN]\n  displayLanguageSelector: false'],
  ['scalar language', 'installerLanguages: en_US\n  displayLanguageSelector: false'],
  ['missing selector', 'installerLanguages: [en_US]'],
  ['enabled selector', 'installerLanguages: [en_US]\n  displayLanguageSelector: true'],
  ['string selector', 'installerLanguages: [en_US]\n  displayLanguageSelector: "false"'],
  ['missing languages', 'displayLanguageSelector: false'],
];

for (const [name, config] of cases) {
  test('the release gate rejects ' + name, () => {
    const dir = mkdtempSync(join(tmpdir(), 'mdpub-nsis-language-'));
    try {
      const file = join(dir, 'electron-builder.yml');
      writeFileSync(file, 'nsis:\n  ' + config + '\n', 'utf8');
      const result = check(file);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /NSIS (installerLanguages|displayLanguageSelector) must be/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
