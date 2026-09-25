// One-time RSOC prompt-library import: appended after existing prompts, duplicates skipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.STATE_DIR = mkdtempSync(join(tmpdir(), 'skalio-prompts-'));
process.env.PROMPT_IMPORT_FILE = join(process.env.STATE_DIR, 'none.json');
const { mergeLibraryExport } = await import('./promptStore.js');

const store = {
  prompts: [
    { id: 'seed-1', name: 'Old one', category: 'Auto', text: 'Existing prompt text', images: ['/prompts/seed1_0.jpg'] },
    { id: 'p_1', name: 'Mine', category: 'General', text: 'user added', images: [], createdAt: '2026-09-01T00:00:00.000Z' },
  ],
  categories: ['Auto', 'General'],
  imports: [],
};
const exported = { prompts: [
  { id: 3, name: 'Third', category: 'Bold text', note: 'desc 3', prompt: 'text three', previews: ['p3-a.png', 'p3-b.png', 'p3-c.png'] },
  { id: 1, name: 'First', category: 'Minimal', note: 'desc 1', prompt: 'text one', previews: ['p1-a.jpg'] },
  { id: 2, name: 'dup by text', category: 'General', prompt: '  existing   PROMPT text ', previews: [] },
  { id: 4, name: 'MINE', category: 'General', prompt: 'different text', previews: [] },
  { id: 5, name: 'Bad file', category: 'General', prompt: 'text five', previews: ['../evil.png', 'missing.png'] },
] };

test('imports after existing prompts, oldest first, skipping duplicates', () => {
  const res = mergeLibraryExport(store, exported, { hasImage: (f) => f !== 'missing.png', now: Date.parse('2026-09-25T00:00:00Z') });
  assert.equal(res.added, 3);
  assert.equal(res.skipped, 2);
  const ids = res.store.prompts.map((p) => p.id);
  assert.deepEqual(ids, ['seed-1', 'p_1', 'lib-1', 'lib-3', 'lib-5']);
  const first = res.store.prompts[2];
  assert.equal(first.tag, 'desc 1');
  assert.deepEqual(first.images, ['/prompts/library/p1-a.jpg']);
  assert.deepEqual(res.store.prompts[3].images, ['/prompts/library/p3-a.png', '/prompts/library/p3-b.png'], 'max 2 images');
  assert.deepEqual(res.store.prompts[4].images, [], 'unsafe/missing files dropped');
  assert.ok(res.store.prompts[2].createdAt < res.store.prompts[3].createdAt);
  assert.ok(res.store.categories.includes('Bold text') && res.store.categories.includes('Minimal'));
});

test('empty export does nothing', () => {
  assert.equal(mergeLibraryExport(store, { prompts: [] }), null);
});
