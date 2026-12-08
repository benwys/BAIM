import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const lib = fileURLToPath(new URL('../../src/lib/', import.meta.url));

test('R2: every vendored file matches its provenance record', () => {
  const provenance = readFileSync(join(lib, 'PROVENANCE.md'), 'utf8');
  const records = new Map();

  for (const line of provenance.split(/\r?\n/).filter(line => line.startsWith('| `'))) {
    const row = /^\| `([^`]+)` \| (\d+\.\d+\.\d+) \| \[[^\]]+\]\((https:\/\/[^\s)]+)\) \| `([a-f0-9]{64})` \|$/.exec(line);
    assert.ok(row, `Invalid provenance record: ${line}`);
    const [, path, , , sha256] = row;
    assert.ok(!records.has(path), `Duplicate provenance record: ${path}`);
    records.set(path, sha256);
  }

  const paths = readdirSync(lib, { recursive: true, withFileTypes: true })
    .filter(entry => !entry.isDirectory())
    .map(entry => {
      assert.ok(entry.isFile(), `Vendored path is not a regular file: ${entry.name}`);
      return relative(lib, join(entry.parentPath, entry.name)).split(sep).join('/');
    })
    .filter(path => path !== 'PROVENANCE.md')
    .sort();

  assert.ok(paths.length > 0, 'Expected vendored files.');
  assert.deepEqual([...records.keys()].sort(), paths, 'Provenance must cover exactly the vendored files.');
  for (const path of paths) {
    const actual = createHash('sha256').update(readFileSync(join(lib, path))).digest('hex');
    assert.equal(actual, records.get(path), `Unexpected SHA-256 for ${path}`);
  }
});
