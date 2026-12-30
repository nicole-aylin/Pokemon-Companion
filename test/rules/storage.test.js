// Tests of ../../storage.rules in the Storage emulator. Run with  npm test  (README.md).
//
// Sprites are for players only: the Storage rules read the person's sprite pass, players/<email>
// in Firestore, and the campaign it names (so the Firestore emulator runs too). The people: P1 is
// in the campaign with a pass; NOPASS is in it but hasn't written a pass yet; OUT is signed in,
// in no campaign, and has a (forged, written with the rules off) pass naming our campaign; LEFT
// left the campaign their pass names; UNV is a member with a pass whose email isn't verified.
import { test, before, beforeEach, after } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, setDoc, deleteDoc, setLogLevel } from 'firebase/firestore';

setLogLevel('silent');

const SPRITE = 'sprites/0ab86ddd.webp';
const BYTES = new Uint8Array([82, 73, 70, 70]);   // the content doesn't matter to the rules
const GM = 'gm@tasmere.test', P1 = 'p1@tasmere.test', NOPASS = 'nopass@tasmere.test', OUT = 'out@tasmere.test',
  LEFT = 'left@tasmere.test', UNV = 'unv@tasmere.test';
const CID = 'camp1';

let env;
before(async () => {
  const here = name => readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8');
  env = await initializeTestEnvironment({
    projectId: 'demo-tasmere',
    firestore: { rules: here('firestore.rules'), host: '127.0.0.1', port: 8080 },
    storage: { rules: here('storage.rules'), host: '127.0.0.1', port: 9199 },
  });
  // what tools/upload_sprites.py puts in the bucket (it doesn't go through these rules)
  await env.withSecurityRulesDisabled(async ctx => {
    await ctx.storage().ref(SPRITE).put(BYTES, { contentType: 'image/webp' });
    await ctx.storage().ref('other/secret.txt').put(BYTES);
  });
});
after(async () => { await env?.cleanup(); });

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'campaigns', CID), { name: 'Test', ownerEmail: GM, members: [GM, P1, NOPASS, UNV], formerMembers: [LEFT] });
    for (const email of [GM, P1, OUT, LEFT, UNV]) await setDoc(doc(db, 'players', email), { cid: CID, at: 1 });
  });
});

const as = (email, verified = true) => env.authenticatedContext(email.split('@')[0], { email, email_verified: verified }).storage();

test('a player whose pass names a campaign that lists them can read a sprite', async () => {
  await assertSucceeds(as(P1).ref(SPRITE).getMetadata());
  await assertSucceeds(as(P1).ref(SPRITE).getDownloadURL());
  await assertSucceeds(as(GM).ref(SPRITE).getMetadata());
});

test('the pass is matched in lower case, as the app writes it', async () => {
  await assertSucceeds(as('P1@tasmere.test').ref(SPRITE).getMetadata());
});

test('a member without a pass can\'t read sprites yet', async () => {
  await assertFails(as(NOPASS).ref(SPRITE).getMetadata());
});

test('a pass naming a campaign that doesn\'t list you is no good (a forged pass, or after leaving)', async () => {
  await assertFails(as(OUT).ref(SPRITE).getMetadata());
  await assertFails(as(LEFT).ref(SPRITE).getMetadata());
});

test('a pass stops working as soon as its campaign drops the player, or is deleted', async () => {
  await assertSucceeds(as(P1).ref(SPRITE).getMetadata());
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'campaigns', CID), { name: 'Test', ownerEmail: GM, members: [GM] }));
  await assertFails(as(P1).ref(SPRITE).getMetadata());
  await env.withSecurityRulesDisabled(ctx => deleteDoc(doc(ctx.firestore(), 'campaigns', CID)));
  await assertFails(as(GM).ref(SPRITE).getMetadata());
});

test('a pass naming a campaign that doesn\'t exist is no good', async () => {
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'players', P1), { cid: 'no-such-campaign', at: 1 }));
  await assertFails(as(P1).ref(SPRITE).getMetadata());
});

test('signed-out people and unverified emails cannot read sprites', async () => {
  await assertFails(env.unauthenticatedContext().storage().ref(SPRITE).getMetadata());
  await assertFails(as(UNV, false).ref(SPRITE).getMetadata());
});

test('nobody can write, change or delete a sprite through the app, not even the owner', async () => {
  const s = as(GM);
  await assertFails(s.ref('sprites/new.webp').put(BYTES));
  await assertFails(s.ref(SPRITE).put(BYTES));
  await assertFails(s.ref(SPRITE).delete());
  await assertFails(s.ref(SPRITE).updateMetadata({ contentType: 'text/plain' }));
});

test('everything outside sprites/ is closed, and so are folders inside it', async () => {
  const s = as(GM);
  await assertFails(s.ref('other/secret.txt').getMetadata());
  await assertFails(s.ref('sprites/nested/x.webp').getMetadata());
  await assertFails(s.ref('other/upload.txt').put(BYTES));
});
