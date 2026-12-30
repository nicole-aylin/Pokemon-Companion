// Tests of ../../storage.rules in the Storage emulator. Run with  npm test  (README.md).
import { test, before, after } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';

const SPRITE = 'sprites/0ab86ddd.webp';
const BYTES = new Uint8Array([82, 73, 70, 70]);   // the content doesn't matter to the rules

let env;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-tasmere',
    storage: { rules: readFileSync(new URL('../../storage.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 9199 },
  });
  // what tools/upload_sprites.py puts in the bucket (it doesn't go through these rules)
  await env.withSecurityRulesDisabled(async ctx => {
    await ctx.storage().ref(SPRITE).put(BYTES, { contentType: 'image/webp' });
    await ctx.storage().ref('other/secret.txt').put(BYTES);
  });
});
after(async () => { await env?.cleanup(); });

const as = (email, verified = true) => env.authenticatedContext(email.split('@')[0], { email, email_verified: verified }).storage();

test('anyone signed in with a verified email can read a sprite', async () => {
  await assertSucceeds(as('p1@tasmere.test').ref(SPRITE).getMetadata());
  await assertSucceeds(as('stranger@gmail.test').ref(SPRITE).getDownloadURL());
});

test('signed-out people and unverified emails cannot read sprites', async () => {
  await assertFails(env.unauthenticatedContext().storage().ref(SPRITE).getMetadata());
  await assertFails(as('unv@tasmere.test', false).ref(SPRITE).getMetadata());
});

test('nobody can write, change or delete a sprite through the app', async () => {
  const s = as('gm@tasmere.test');
  await assertFails(s.ref('sprites/new.webp').put(BYTES));
  await assertFails(s.ref(SPRITE).put(BYTES));
  await assertFails(s.ref(SPRITE).delete());
  await assertFails(s.ref(SPRITE).updateMetadata({ contentType: 'text/plain' }));
});

test('everything outside sprites/ is closed, and so are folders inside it', async () => {
  const s = as('gm@tasmere.test');
  await assertFails(s.ref('other/secret.txt').getMetadata());
  await assertFails(s.ref('sprites/nested/x.webp').getMetadata());
  await assertFails(s.ref('other/upload.txt').put(BYTES));
});
