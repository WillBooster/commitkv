import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Store } from '../../src/index.ts';

test('values written as strings and bytes survive reopening', () => {
  const directory = temporaryDirectory();
  const binary = new Uint8Array([0, 255, 128, 10]);
  const store = new Store(directory);
  store.put('é', 'first');
  store.put(binary, binary);
  store.put('é', 'こんにちは');

  const reopened = new Store(directory);
  expect(reopened.get('é')?.toString()).toBe('こんにちは');
  expect(new Uint8Array(reopened.get(binary) ?? [])).toEqual(binary);
  expect(reopened.get('missing')).toBeUndefined();
  expect(reopened.has('é')).toBe(true);
  expect(reopened.has('missing')).toBe(false);
  expect(reopened.size).toBe(2);
  expect(
    reopened
      .keys()
      .map((key) => key.toString('hex'))
      .toSorted()
  ).toEqual(['00ff800a', 'c3a9']);
});

test('a store sees what another store wrote after refresh', () => {
  const directory = temporaryDirectory();
  const reader = new Store(directory);
  new Store(directory).put('key', 'value');
  expect(reader.get('key')).toBeUndefined();
  reader.refresh();
  expect(reader.get('key')?.toString()).toBe('value');
});

test('a record that does not fit in a segment is rejected and no segment exceeds the limit', () => {
  const directory = temporaryDirectory();
  const maxSegmentBytes = 4096;
  const store = new Store(directory, { maxSegmentBytes });
  expect(() => store.put('huge', crypto.getRandomValues(new Uint8Array(maxSegmentBytes)))).toThrow(
    expect.objectContaining({ code: 'InvalidArg' })
  );
  for (let i = 0; i < 20; i++) store.put(`key-${i}`, crypto.getRandomValues(new Uint8Array(1000)));
  const sizes = fs
    .readdirSync(directory)
    .filter((name) => name.endsWith('.ckv'))
    .map((name) => fs.statSync(path.join(directory, name)).size);
  expect(sizes.length).toBeGreaterThan(1);
  expect(Math.max(...sizes)).toBeLessThanOrEqual(maxSegmentBytes);
  expect(() => new Store(directory, { maxSegmentBytes: 1 })).toThrow(expect.objectContaining({ code: 'InvalidArg' }));
});

test('a store reads segments that commitkv 1.1.9 wrote', () => {
  const directory = temporaryDirectory();
  fs.cpSync(path.resolve(import.meta.dir, '../fixtures/format1'), directory, { recursive: true });
  const store = new Store(directory);
  const binary = new Uint8Array([0, 255, 128, 10]);
  expect(store.size).toBe(10);
  expect(store.get('empty')?.toString()).toBe('');
  expect(new Uint8Array(store.get(binary) ?? [])).toEqual(binary);
  // Revision 2 was written by a second process, so its group is coded against the first one.
  for (const [id, revision] of [1, 1, 2, 2, 2, 2].entries()) {
    expect(store.get(`doc/${id}`)?.toString()).toBe(
      `# Document ${id}, revision ${revision}\n${`Cached answer ${id} 日本語 ✅\n`.repeat(50)}`
    );
  }
  // Hashes hardly compress, so these records reach the checksum code for long inputs, which small records do not.
  for (const size of [300, 6000]) {
    const hashes = Array.from({ length: Math.ceil(size / 32) }, (_, i) =>
      createHash('sha256').update(`${size}/${i}`).digest()
    );
    const value = Buffer.concat(hashes).subarray(0, size);
    expect(store.get(`bytes/${size}`)?.equals(value)).toBe(true);
  }
});

function temporaryDirectory(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'commitkv-'));
}
