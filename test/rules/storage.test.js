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
// trainer sprites (uploaded by a trainer's player): trainers/<campaign>/<trainer>/sprite.webp
const trainerSprite = (tid, cid = CID) => `trainers/${cid}/${tid}/sprite.webp`;
const WEBP = { contentType: 'image/webp' };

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
    await ctx.storage().ref(trainerSprite('t1')).put(BYTES, WEBP);
    await ctx.storage().ref(`trainers/${CID}/t1/notes.txt`).put(BYTES);
  });
});
after(async () => { await env?.cleanup(); });

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'campaigns', CID), { name: 'Test', ownerEmail: GM, members: [GM, P1, NOPASS, UNV], formerMembers: [LEFT] });
    for (const email of [GM, P1, OUT, LEFT, UNV]) await setDoc(doc(db, 'players', email), { cid: CID, at: 1 });
    // trainer sheets as backend.js saves them, with `owner` copied out: t1 is P1's, t2 is NOPASS's,
    // t3 has no owner. camp2 is a campaign P1 isn't in, with a trainer OUT plays.
    await setDoc(doc(db, 'campaigns', CID, 'trainers', 't1'), { json: '{}', by: P1, owner: P1 });
    await setDoc(doc(db, 'campaigns', CID, 'trainers', 't2'), { json: '{}', by: NOPASS, owner: NOPASS });
    await setDoc(doc(db, 'campaigns', CID, 'trainers', 't3'), { json: '{}', by: GM });
    await setDoc(doc(db, 'campaigns', 'camp2'), { name: 'Other', ownerEmail: OUT, members: [OUT] });
    await setDoc(doc(db, 'campaigns', 'camp2', 'trainers', 'o1'), { json: '{}', by: OUT, owner: OUT });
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

// ------------------------------------------------------------------ trainer sprites (uploads)
test("a campaign's members can read its trainers' sprites, with or without a sprite pass", async () => {
  await assertSucceeds(as(P1).ref(trainerSprite('t1')).getMetadata());
  await assertSucceeds(as(NOPASS).ref(trainerSprite('t1')).getMetadata());   // no pass needed here
  await assertSucceeds(as(GM).ref(trainerSprite('t1')).getMetadata());
});

test("outsiders, former members, unverified emails and signed-out people can't read trainer sprites", async () => {
  await assertFails(as(OUT).ref(trainerSprite('t1')).getMetadata());          // a pass naming the campaign doesn't help
  await assertFails(as(LEFT).ref(trainerSprite('t1')).getMetadata());
  await assertFails(as(UNV, false).ref(trainerSprite('t1')).getMetadata());
  await assertFails(env.unauthenticatedContext().storage().ref(trainerSprite('t1')).getMetadata());
});

test("a trainer's player uploads, replaces and removes their trainer's sprite", async () => {
  const s = as(P1);
  await assertSucceeds(s.ref(trainerSprite('t1')).put(BYTES, WEBP));
  await assertSucceeds(s.ref(trainerSprite('t1')).put(BYTES, WEBP));          // a new picture
  await assertSucceeds(s.ref(trainerSprite('t1')).delete());
  await env.withSecurityRulesDisabled(ctx => ctx.storage().ref(trainerSprite('t1')).put(BYTES, WEBP));
});

test("the campaign owner can upload or remove any trainer's sprite, even one with no owner", async () => {
  await assertSucceeds(as(GM).ref(trainerSprite('t2')).put(BYTES, WEBP));
  await assertSucceeds(as(GM).ref(trainerSprite('t3')).put(BYTES, WEBP));
  await assertSucceeds(as(GM).ref(trainerSprite('t2')).delete());
});

test("once a campaign is deleted, even its owner can't remove its trainer sprites (so the app removes them first)", async () => {
  await assertSucceeds(as(GM).ref(trainerSprite('t1')).getMetadata());
  await env.withSecurityRulesDisabled(ctx => deleteDoc(doc(ctx.firestore(), 'campaigns', CID)));
  await assertFails(as(GM).ref(trainerSprite('t1')).delete());
});

test("a player can't upload or remove another player's trainer sprite", async () => {
  await assertFails(as(NOPASS).ref(trainerSprite('t1')).put(BYTES, WEBP));
  await assertFails(as(NOPASS).ref(trainerSprite('t1')).delete());
  await assertFails(as(P1).ref(trainerSprite('t2')).put(BYTES, WEBP));
  await assertFails(as(P1).ref(trainerSprite('t3')).put(BYTES, WEBP), 'a trainer with no owner is the GM\'s');
  await assertFails(as(P1).ref(trainerSprite('nobody')).put(BYTES, WEBP), 'no such trainer');
});

test("nobody uploads to a campaign they're not in, even for a trainer they play there", async () => {
  await assertFails(as(P1).ref(trainerSprite('o1', 'camp2')).put(BYTES, WEBP));
  await assertFails(as(OUT).ref(trainerSprite('t1')).put(BYTES, WEBP));
  await assertSucceeds(as(OUT).ref(trainerSprite('o1', 'camp2')).put(BYTES, WEBP));
  // someone who left keeps their trainer sheet, but not their upload rights
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'campaigns', CID, 'trainers', 'tl'), { json: '{}', by: LEFT, owner: LEFT }));
  await assertFails(as(LEFT).ref(trainerSprite('tl')).put(BYTES, WEBP));
  await assertFails(as(UNV, false).ref(trainerSprite('t1')).put(BYTES, WEBP));
});

test('an upload must be a WebP of at most 100 KB', async () => {
  const s = as(P1);
  await assertSucceeds(s.ref(trainerSprite('t1')).put(new Uint8Array(100 * 1024), WEBP));
  await assertFails(s.ref(trainerSprite('t1')).put(new Uint8Array(100 * 1024 + 1), WEBP));
  await assertFails(s.ref(trainerSprite('t1')).put(BYTES, { contentType: 'image/png' }));
  await assertFails(s.ref(trainerSprite('t1')).put(BYTES, { contentType: 'image/svg+xml' }));
  await assertFails(s.ref(trainerSprite('t1')).put(BYTES, { contentType: 'text/html' }));
  await assertFails(s.ref(trainerSprite('t1')).put(BYTES));                    // no type given
});

test("only sprite.webp: no other file in a trainer's folder, and no deeper folders", async () => {
  const s = as(P1);
  await assertFails(s.ref(`trainers/${CID}/t1/other.webp`).put(BYTES, WEBP));
  await assertFails(s.ref(`trainers/${CID}/t1/notes.txt`).getMetadata());
  await assertFails(as(GM).ref(`trainers/${CID}/t1/notes.txt`).getMetadata());
  await assertFails(s.ref(`trainers/${CID}/t1/x/sprite.webp`).put(BYTES, WEBP));
  await assertFails(s.ref(`trainers/${CID}/sprite.webp`).put(BYTES, WEBP));
});

// ------------------------------------------------------------------ NPC sprites (views/story.js)
// npcs/<campaign>/<npc>/sprite.webp: any member, as any member can change an NPC
const npcSprite = (nid, cid = CID) => `npcs/${cid}/${nid}/sprite.webp`;

test('any member uploads, reads and removes an NPC sprite; outsiders and the unverified can\'t', async () => {
  await assertSucceeds(as(P1).ref(npcSprite('n1')).put(BYTES, WEBP));
  await assertSucceeds(as(NOPASS).ref(npcSprite('n1')).getMetadata());     // no sprite pass needed
  await assertSucceeds(as(GM).ref(npcSprite('n1')).put(BYTES, WEBP));
  await assertFails(as(OUT).ref(npcSprite('n1')).getMetadata());
  await assertFails(as(LEFT).ref(npcSprite('n1')).getMetadata());
  await assertFails(as(OUT).ref(npcSprite('n1')).put(BYTES, WEBP));
  await assertFails(as(UNV, false).ref(npcSprite('n1')).put(BYTES, WEBP));
  await assertFails(env.unauthenticatedContext().storage().ref(npcSprite('n1')).getMetadata());
  await assertFails(as(P1).ref(npcSprite('o1', 'camp2')).put(BYTES, WEBP));
  await assertFails(as(OUT).ref(npcSprite('n1')).delete());
  await assertSucceeds(as(P1).ref(npcSprite('n1')).delete());
});

test('an NPC sprite must be a WebP of at most 100 KB, named sprite.webp', async () => {
  const s = as(P1);
  await assertSucceeds(s.ref(npcSprite('n2')).put(new Uint8Array(100 * 1024), WEBP));
  await assertFails(s.ref(npcSprite('n2')).put(new Uint8Array(100 * 1024 + 1), WEBP));
  await assertFails(s.ref(npcSprite('n2')).put(BYTES, { contentType: 'image/png' }));
  await assertFails(s.ref(npcSprite('n2')).put(BYTES));
  await assertFails(s.ref(`npcs/${CID}/n2/other.webp`).put(BYTES, WEBP));
  await assertFails(s.ref(`npcs/${CID}/n2/x/sprite.webp`).put(BYTES, WEBP));
  await assertFails(s.ref(`npcs/${CID}/sprite.webp`).put(BYTES, WEBP));
});

// ------------------------------------------------------------------ handouts (chat-extras.js)
// handouts/<campaign>/<all, or a player's email>/<id>.webp
const handout = (folder, id = 'h1', cid = CID) => `handouts/${cid}/${folder}/${id}.webp`;

test("any member uploads a handout for the table, and every member reads it; outsiders don't", async () => {
  await assertSucceeds(as(P1).ref(handout('all')).put(BYTES, WEBP));
  await assertSucceeds(as(NOPASS).ref(handout('all')).getMetadata());                 // no sprite pass needed
  await assertSucceeds(as(GM).ref(handout('all')).getMetadata());
  await assertFails(as(OUT).ref(handout('all')).getMetadata());
  await assertFails(as(LEFT).ref(handout('all')).getMetadata());
  await assertFails(as(UNV, false).ref(handout('all')).getMetadata());
  await assertFails(as(OUT).ref(handout('all', 'h2')).put(BYTES, WEBP));
  await assertFails(env.unauthenticatedContext().storage().ref(handout('all')).getMetadata());
});

test('a whispered handout: only that player and the owner read it; only the owner uploads to another player', async () => {
  await assertSucceeds(as(GM).ref(handout(P1, 'w1')).put(BYTES, WEBP));
  await assertSucceeds(as(P1).ref(handout(P1, 'w1')).getMetadata());
  await assertFails(as(NOPASS).ref(handout(P1, 'w1')).getMetadata());
  await assertSucceeds(as(P1).ref(handout(P1, 'w2')).put(BYTES, WEBP));               // to their own folder
  await assertFails(as(P1).ref(handout(NOPASS, 'w3')).put(BYTES, WEBP));
});

test('a handout must be a WebP of at most 1 MB, with a plain name, and never replaces one already there', async () => {
  const s = as(P1);
  await assertSucceeds(s.ref(handout('all', 'big')).put(new Uint8Array(1024 * 1024), WEBP));
  await assertFails(s.ref(handout('all', 'huge')).put(new Uint8Array(1024 * 1024 + 1), WEBP));
  await assertFails(s.ref(handout('all', 'png')).put(BYTES, { contentType: 'image/png' }));
  await assertFails(s.ref(handout('all', 'none')).put(BYTES));
  await assertFails(s.ref(`handouts/${CID}/all/notes.txt`).put(BYTES, WEBP));
  await assertFails(s.ref(`handouts/${CID}/all/x/deeper.webp`).put(BYTES, WEBP));
  await assertSucceeds(s.ref(handout('all', 'once')).put(BYTES, WEBP));
  await assertFails(s.ref(handout('all', 'once')).put(BYTES, WEBP));                  // no replacing
  await assertFails(as(GM).ref(handout('all', 'once')).put(BYTES, WEBP));
});

test('only the campaign owner removes a handout, and nobody uploads into a campaign they are not in', async () => {
  await assertSucceeds(as(P1).ref(handout('all', 'gone')).put(BYTES, WEBP));
  await assertFails(as(P1).ref(handout('all', 'gone')).delete());                      // not even its uploader
  await assertSucceeds(as(GM).ref(handout('all', 'gone')).delete());
  await assertFails(as(P1).ref(handout('all', 'x', 'camp2')).put(BYTES, WEBP));
});
