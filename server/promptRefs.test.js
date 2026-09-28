// Prompt preview -> Skalio file-manager URL: uploaded once, then reused from the store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.STATE_DIR = mkdtempSync(join(tmpdir(), 'skalio-promptrefs-'));
process.env.PROMPT_IMPORT_FILE = join(process.env.STATE_DIR, 'none.json');
const { getPromptStore, savePromptStore } = await import('./promptStore.js');
const { resolvePromptRefs } = await import('./promptRefs.js');

const DATA = 'data:image/png;base64,' + Buffer.from('fake-png').toString('base64');

test('uploads each preview once, caches the URL, reports unusable prompts', async () => {
  const store = getPromptStore();
  savePromptStore({ prompts: [
    ...store.prompts,
    { id: 'u1', name: 'Uploaded', text: 't', images: [DATA] },
    { id: 'u2', name: 'No image', text: 't', images: [] },
    { id: 'u3', name: 'Missing file', text: 't', images: ['/prompts/library/does-not-exist.jpg'] },
  ] });
  let uploads = 0;
  const client = { uploadFileFromBuffer: async ({ buffer, contentType }) => { uploads++; assert.equal(contentType, 'image/png'); assert.equal(buffer.toString(), 'fake-png'); return { URL: 'https://storage.googleapis.com/file_manager_bucket/x.png' }; } };
  const r1 = await resolvePromptRefs(client, ['u1', 'u2', 'u3', 'gone']);
  assert.deepEqual(r1.refs.map(({ id, name, url }) => ({ id, name, url })), [{ id: 'u1', name: 'Uploaded', url: 'https://storage.googleapis.com/file_manager_bucket/x.png' }]);
  assert.match(r1.refs[0].instructions, /BACKGROUND/);
  assert.deepEqual(r1.failed.map((f) => f.id), ['u2', 'u3', 'gone']);
  const r2 = await resolvePromptRefs(client, ['u1']);
  assert.equal(r2.refs[0].url, 'https://storage.googleapis.com/file_manager_bucket/x.png');
  assert.equal(uploads, 1, 'second launch reuses the stored URL');
});

test('seed images under /prompts/ are read from the client folder', async () => {
  const store = getPromptStore();
  const seed = store.prompts.find((p) => (p.images || [])[0]?.startsWith('/prompts/'));
  assert.ok(seed, 'a seed prompt with a /prompts/ image exists');
  let got;
  const client = { uploadFileFromBuffer: async (a) => { got = a; return { URL: 'https://fm/seed.jpg' }; } };
  const r = await resolvePromptRefs(client, [seed.id]);
  assert.equal(r.refs[0].url, 'https://fm/seed.jpg');
  assert.ok(got.buffer.length > 100 && /^image\//.test(got.contentType));
});

test('background detection: plain designs get the hard keep-background rule', async () => {
  const { backgroundOf, promptRefInstructionsFor } = await import('./promptRefs.js');
  assert.equal(backgroundOf({ text: 'Background: a solid pure black (#000000) fill, no texture or imagery.' }).kind, 'plain');
  assert.equal(backgroundOf({ name: 'Solid Color Background', text: 'choose 1 vivid color' }).kind, 'plain');
  assert.equal(backgroundOf({ name: 'Background Image', text: 'Relevant Photographic Background' }).kind, 'photo');
  assert.equal(backgroundOf({ text: 'Background: a bright, soft, professional photo that illustrates the topic' }).kind, 'photo');
  assert.equal(backgroundOf({ text: 'Background: deep royal blue (#1C3FA0) with darker blue diagonal light rays.\nIn each corner: glossy cartoon objects' }).kind, 'graphic');
  assert.equal(backgroundOf({ text: 'Background: a flat pure black (#080808) fill, no photograph' }).kind, 'plain', 'negated photo is not a photo');
  const i = promptRefInstructionsFor({ text: 'Background: a solid pure black (#000000) fill, no texture or imagery.' });
  assert.match(i, /Do NOT add any photo/);
  assert.match(i, /solid pure black/);
  assert.match(i, /NEVER use a serif/);
});
