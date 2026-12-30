// Tests of ../../firestore.rules in the Firestore emulator. Run with  npm test  (README.md).
//
// The people: GM owns the campaign; P1 and P2 are players; OUT is signed in but not a member;
// UNV is a member whose email isn't verified. Documents are shaped as backend.js saves them:
// { json, updated, by } with `owner` copied out of the JSON for character sheets and notes.
import { test, before, beforeEach, after } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import {
  doc, getDoc, setDoc, updateDoc, deleteDoc, collection, query, where, getDocs, arrayUnion, arrayRemove, setLogLevel,
} from 'firebase/firestore';

// the SDK logs every refused write, and most of these tests are about refusals
setLogLevel('silent');

const GM = 'gm@tasmere.test', P1 = 'p1@tasmere.test', P2 = 'p2@tasmere.test', OUT = 'out@tasmere.test', UNV = 'unv@tasmere.test';
const CID = 'camp1', CODE = 'invite-abc';

let env;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-tasmere',
    firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
after(async () => { await env?.cleanup(); });

/** The Firestore of someone signed in with Google. */
const as = (email, verified = true) => env.authenticatedContext(email.split('@')[0], { email, email_verified: verified }).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const camp = db => doc(db, 'campaigns', CID);
const sub = (db, coll, id) => doc(db, 'campaigns', CID, coll, id);
/** A document as backend.js pack() writes it. */
const packed = (by, extra = {}) => ({ json: '{}', updated: Date.now(), by, ...extra });

const RECORD = { name: 'Test', ownerEmail: GM, members: [GM, P1, P2, UNV], inviteCode: CODE, created: 1 };

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(camp(db), RECORD);
    await setDoc(sub(db, 'gm_notes', 'n1'), packed(GM));
    await setDoc(sub(db, `private_${P1}`, 'n1'), packed(P1));
    await setDoc(sub(db, 'rules', 'manifest'), packed(GM));
    await setDoc(sub(db, 'marts', 'regional'), packed(GM));
    await setDoc(sub(db, 'rolls', 'r1'), packed(P1));
    await setDoc(sub(db, 'chat', 'c1'), packed(P1));
    await setDoc(sub(db, 'trainers', 't1'), packed(P1, { owner: P1 }));
    await setDoc(sub(db, 'pokemon', 'pk1'), packed(P1, { owner: P1 }));
    await setDoc(sub(db, 'notes', 'mine'), packed(P1, { owner: P1 }));
    await setDoc(sub(db, 'notes', 'old'), packed(P1));            // from before notes had owners
    await setDoc(sub(db, 'locations', 'l1'), packed(GM));
    await setDoc(sub(db, 'stock', 's1'), packed(GM));
  });
});

// ------------------------------------------------------------------ the campaign record
test('members can read the campaign; outsiders, unverified and signed-out people cannot', async () => {
  await assertSucceeds(getDoc(camp(as(P1))));
  await assertFails(getDoc(camp(as(OUT))));
  await assertFails(getDoc(camp(as(UNV, false))));
  await assertFails(getDoc(camp(anon())));
});

test('the campaign list query (members array-contains me) is allowed', async () => {
  const db = as(P1);
  await assertSucceeds(getDocs(query(collection(db, 'campaigns'), where('members', 'array-contains', P1))));
  // a query that could return campaigns I'm not in is refused
  await assertFails(getDocs(collection(db, 'campaigns')));
});

test('anyone signed in can create a campaign, only with themselves as owner and member', async () => {
  await assertSucceeds(setDoc(doc(as(OUT), 'campaigns', 'new1'), { name: 'Mine', ownerEmail: OUT, members: [OUT] }));
  await assertFails(setDoc(doc(as(OUT), 'campaigns', 'new2'), { name: 'Theirs', ownerEmail: GM, members: [OUT, GM] }));
  await assertFails(setDoc(doc(as(OUT), 'campaigns', 'new3'), { name: 'Not in it', ownerEmail: OUT, members: [GM] }));
  await assertFails(setDoc(doc(as(UNV, false), 'campaigns', 'new4'), { name: 'Unverified', ownerEmail: UNV, members: [UNV] }));
});

test('only the owner changes the record, and the owner must stay a member', async () => {
  await assertSucceeds(updateDoc(camp(as(GM)), { name: 'Renamed', lastBackup: 5 }));
  await assertSucceeds(updateDoc(camp(as(GM)), { members: [GM, P1], formerMembers: [P2, UNV] }));
  await assertFails(updateDoc(camp(as(P1)), { name: 'Hijacked' }));
  await assertFails(updateDoc(camp(as(P1)), { lastBackup: 5 }));
  await assertFails(updateDoc(camp(as(GM)), { members: [P1] }));
  // handing over ownership to a member is fine; to a non-member is not
  await assertFails(updateDoc(camp(as(GM)), { ownerEmail: OUT }));
  await assertSucceeds(updateDoc(camp(as(GM)), { ownerEmail: P1 }));
});

test('joining by invite link: only yourself, only with the right code, nothing else', async () => {
  const join = (email, code, extra = {}) => updateDoc(camp(as(email)), { members: arrayUnion(email), joinCode: code, ...extra });
  await assertFails(join(OUT, 'wrong'));
  await assertFails(join(OUT, CODE, { name: 'Also renamed' }));
  await assertFails(updateDoc(camp(as(OUT)), { members: arrayUnion(OUT, 'friend@tasmere.test'), joinCode: CODE }));
  await assertSucceeds(join(OUT, CODE));
  // the owner turns the link off: nobody else can join
  await updateDoc(camp(as(GM)), { inviteCode: '' });
  await assertFails(join('late@tasmere.test', ''));
});

test('leaving: a player moves only their own email from members to formerMembers', async () => {
  // without formerMembers, or taking someone else out, or changing anything else: refused
  await assertFails(updateDoc(camp(as(P1)), { members: arrayRemove(P1) }));
  await assertFails(updateDoc(camp(as(P1)), { members: arrayRemove(P1, P2), formerMembers: arrayUnion(P1) }));
  await assertFails(updateDoc(camp(as(P1)), { members: arrayRemove(P1), formerMembers: arrayUnion(P1, P2) }));
  await assertFails(updateDoc(camp(as(P1)), { members: arrayRemove(P1), formerMembers: arrayUnion(P1), name: 'Bye' }));
  // as backend.js leaveCampaign does it
  await assertSucceeds(updateDoc(camp(as(P1)), { members: arrayRemove(P1), formerMembers: arrayUnion(P1) }));
  // the owner can't leave (they hand over ownership or delete the campaign)
  await assertFails(updateDoc(camp(as(GM)), { members: arrayRemove(GM), formerMembers: arrayUnion(GM) }));
});

test('someone who left can leave no further, and loses access', async () => {
  await updateDoc(camp(as(P1)), { members: arrayRemove(P1), formerMembers: arrayUnion(P1) });
  await assertFails(getDoc(camp(as(P1))));
  await assertFails(getDoc(sub(as(P1), 'trainers', 't1')));
  await assertFails(getDoc(sub(as(P1), `private_${P1}`, 'n1')));
});

test('only the owner deletes the campaign', async () => {
  await assertFails(deleteDoc(camp(as(P1))));
  await assertSucceeds(deleteDoc(camp(as(GM))));
});

// ------------------------------------------------------------------ inside the campaign
test('outsiders and signed-out people read nothing inside', async () => {
  for (const db of [as(OUT), anon(), as(UNV, false)]) {
    await assertFails(getDoc(sub(db, 'trainers', 't1')));
    await assertFails(getDoc(sub(db, 'chat', 'c1')));
  }
  await assertFails(setDoc(sub(as(OUT), 'locations', 'x'), packed(OUT)));
});

test('gm_ collections are the owner\'s alone', async () => {
  await assertSucceeds(getDoc(sub(as(GM), 'gm_notes', 'n1')));
  await assertSucceeds(setDoc(sub(as(GM), 'gm_notes', 'n2'), packed(GM)));
  await assertFails(getDoc(sub(as(P1), 'gm_notes', 'n1')));
  await assertFails(getDocs(collection(as(P1), 'campaigns', CID, 'gm_notes')));
  await assertFails(setDoc(sub(as(P1), 'gm_notes', 'n3'), packed(P1)));
  await assertFails(setDoc(sub(as(P1), 'gm_rumors', 'r1'), packed(P1)));
});

test('private_<email> is that player\'s and the owner\'s', async () => {
  const mine = `private_${P1}`;
  await assertSucceeds(getDoc(sub(as(P1), mine, 'n1')));
  await assertSucceeds(setDoc(sub(as(P1), mine, 'n2'), packed(P1)));
  await assertSucceeds(getDoc(sub(as(GM), mine, 'n1')));
  await assertSucceeds(setDoc(sub(as(GM), mine, 'w1'), packed(GM)));   // the owner's whisper to P1
  await assertSucceeds(deleteDoc(sub(as(P1), mine, 'w1')));            // whispers aren't append-only
  await assertFails(getDoc(sub(as(P2), mine, 'n1')));
  await assertFails(setDoc(sub(as(P2), mine, 'n3'), packed(P2)));
  // the email in the collection name must match exactly
  await assertFails(getDoc(sub(as(P1), `private_${P1.toUpperCase()}`, 'n1')));
});

test('rules and marts: every member reads, only the owner writes', async () => {
  for (const coll of ['rules', 'marts']) {
    const id = coll === 'rules' ? 'manifest' : 'regional';
    await assertSucceeds(getDoc(sub(as(P1), coll, id)));
    await assertFails(setDoc(sub(as(P1), coll, id), packed(P1)));
    await assertFails(setDoc(sub(as(P1), coll, 'new'), packed(P1)));
    await assertFails(deleteDoc(sub(as(P1), coll, id)));
    await assertSucceeds(setDoc(sub(as(GM), coll, id), packed(GM)));
  }
});

test('`by` must be your own email on every create and update, the owner\'s too', async () => {
  await assertSucceeds(setDoc(sub(as(P1), 'chat', 'c2'), packed(P1)));
  await assertFails(setDoc(sub(as(P1), 'chat', 'c3'), packed(P2)));
  await assertFails(setDoc(sub(as(P1), 'rolls', 'r2'), packed(GM)));
  await assertFails(setDoc(sub(as(P1), 'history', 'h1'), packed(P2)));
  await assertFails(setDoc(sub(as(P1), 'locations', 'l2'), { json: '{}', updated: 1 }));   // no `by`
  await assertFails(setDoc(sub(as(P1), 'locations', 'l1'), packed(P2)));                  // update
  await assertFails(setDoc(sub(as(GM), 'chat', 'c4'), packed(P1)));                       // owner too
  await assertSucceeds(setDoc(sub(as(P1), 'locations', 'l1'), packed(P1)));
});

test('chat, rolls, history, gm_history and ledger are append-only', async () => {
  await assertSucceeds(setDoc(sub(as(P1), 'ledger', 'e1'), packed(P1)));
  for (const [coll, id] of [['rolls', 'r1'], ['chat', 'c1'], ['ledger', 'e1']]) {
    await assertFails(setDoc(sub(as(P1), coll, id), packed(P1)));    // not even the writer
    await assertFails(setDoc(sub(as(GM), coll, id), packed(GM)));    // not even the owner
    await assertFails(deleteDoc(sub(as(P1), coll, id)));
    await assertSucceeds(deleteDoc(sub(as(GM), coll, id)));          // the owner can delete
  }
  await assertSucceeds(setDoc(sub(as(GM), 'gm_history', 'h1'), packed(GM)));
  await assertFails(setDoc(sub(as(GM), 'gm_history', 'h1'), packed(GM)));
});

test('character sheets: only their player (or the owner) creates, changes or deletes them', async () => {
  await assertSucceeds(setDoc(sub(as(P1), 'trainers', 't2'), packed(P1, { owner: P1 })));
  await assertFails(setDoc(sub(as(P1), 'trainers', 't3'), packed(P1, { owner: P2 })));
  await assertFails(setDoc(sub(as(P1), 'eggs', 'e1'), packed(P1)));                         // no owner
  await assertSucceeds(getDoc(sub(as(P2), 'trainers', 't1')));                              // everyone reads
  await assertFails(setDoc(sub(as(P2), 'trainers', 't1'), packed(P2, { owner: P2 })));      // not theirs
  await assertFails(deleteDoc(sub(as(P2), 'trainers', 't1')));
  await assertSucceeds(setDoc(sub(as(P1), 'trainers', 't1'), packed(P1, { owner: P1 })));
  // a trainer can't be handed to someone else...
  await assertFails(setDoc(sub(as(P1), 'trainers', 't1'), packed(P1, { owner: P2 })));
  // ...but a Pokemon can (a trade), and then it is no longer P1's to change
  await assertSucceeds(setDoc(sub(as(P1), 'pokemon', 'pk1'), packed(P1, { owner: P2 })));
  await assertFails(setDoc(sub(as(P1), 'pokemon', 'pk1'), packed(P1, { owner: P1 })));
  await assertSucceeds(setDoc(sub(as(P2), 'pokemon', 'pk1'), packed(P2, { owner: P2 })));
  // the owner may change and delete any sheet
  await assertSucceeds(setDoc(sub(as(GM), 'trainers', 't1'), packed(GM, { owner: P1 })));
  await assertSucceeds(deleteDoc(sub(as(GM), 'trainers', 't1')));
});

test('shared notes: owned by their writer; old notes without an owner are claimed on first save', async () => {
  await assertSucceeds(setDoc(sub(as(P1), 'notes', 'recap'), packed(P1, { owner: P1 })));
  await assertFails(setDoc(sub(as(P1), 'notes', 'recap2'), packed(P1)));                   // no owner: refused
  await assertFails(setDoc(sub(as(P2), 'notes', 'mine'), packed(P2, { owner: P2 })));
  await assertFails(deleteDoc(sub(as(P2), 'notes', 'mine')));
  await assertSucceeds(setDoc(sub(as(GM), 'notes', 'mine'), packed(GM, { owner: P1 })));
  // an old note: the first player to save it must make it theirs
  await assertFails(setDoc(sub(as(P2), 'notes', 'old'), packed(P2, { owner: P1 })));
  await assertSucceeds(setDoc(sub(as(P2), 'notes', 'old'), packed(P2, { owner: P2 })));
  await assertFails(setDoc(sub(as(P1), 'notes', 'old'), packed(P1, { owner: P1 })));
});

test('the world and the story: any member changes them, only the owner deletes from them', async () => {
  await assertSucceeds(setDoc(sub(as(P1), 'locations', 'l1'), packed(P1)));
  await assertSucceeds(setDoc(sub(as(P1), 'threads', 'th1'), packed(P1)));
  for (const coll of ['regions', 'biomes', 'locations', 'swarms', 'meta', 'threads', 'npcs', 'countdowns', 'rumors']) {
    await env.withSecurityRulesDisabled(ctx => setDoc(sub(ctx.firestore(), coll, 'x'), packed(GM)));
    await assertFails(deleteDoc(sub(as(P1), coll, 'x')), `${coll}: player delete`);
    await assertSucceeds(deleteDoc(sub(as(GM), coll, 'x')), `${coll}: owner delete`);
  }
});

test('everything else is fully shared: any member creates, changes and deletes', async () => {
  for (const coll of ['stock', 'trades', 'encounters', 'journeys', 'battles', 'contests', 'days', 'activities']) {
    await assertSucceeds(setDoc(sub(as(P1), coll, 'x'), packed(P1)));
    await assertSucceeds(setDoc(sub(as(P2), coll, 'x'), packed(P2)));
    await assertSucceeds(deleteDoc(sub(as(P2), coll, 'x')));
  }
});
