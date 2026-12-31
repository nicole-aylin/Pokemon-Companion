// Tests of ../../firestore.rules in the Firestore emulator. Run with  npm test  (README.md).
//
// The people: GM owns the campaign; P1 and P2 are players; OUT is signed in but not a member;
// UNV is a member whose email isn't verified. Documents are shaped as backend.js saves them:
// { json, updated, by } with `owner` copied out of the JSON for character sheets and notes.
import { test, before, beforeEach, after } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import {
  doc, getDoc, setDoc, updateDoc, deleteDoc, collection, query, where, getDocs, arrayUnion, arrayRemove, setLogLevel,
} from 'firebase/firestore';

// the SDK logs every refused write, and most of these tests are about refusals
setLogLevel('silent');

const GM = 'gm@tasmere.test', P1 = 'p1@tasmere.test', P2 = 'p2@tasmere.test', OUT = 'out@tasmere.test', UNV = 'unv@tasmere.test';
// the campaign makers list (settings/creators): MAKER is on it but in no campaign yet
const MAKER = 'maker@tasmere.test';
const CID = 'camp1', CODE = 'invite-abc';

let env;
before(async () => {
  // On Windows the Firestore emulator can report itself ready a moment before it accepts rules
  // (ECONNRESET), so this tries for up to 15 seconds. A real problem in the rules still fails.
  const rules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
  for (let tries = 1; ; tries++) {
    try {
      env = await initializeTestEnvironment({ projectId: 'demo-tasmere', firestore: { rules, host: '127.0.0.1', port: 8080 } });
      return;
    } catch (e) {
      if (e?.code !== 'ECONNRESET' && e?.code !== 'ECONNREFUSED' || tries >= 30) throw e;
      await new Promise(r => setTimeout(r, 500));
    }
  }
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
    await setDoc(doc(db, 'settings', 'creators'), { emails: [GM, P1, MAKER, UNV] });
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

test('people on the makers list can create a campaign, only with themselves as owner and member', async () => {
  await assertSucceeds(setDoc(doc(as(MAKER), 'campaigns', 'new1'), { name: 'Solo', ownerEmail: MAKER, members: [MAKER] }));
  await assertSucceeds(setDoc(doc(as(P1), 'campaigns', 'new1b'), { name: 'P1 solo', ownerEmail: P1, members: [P1] }));
  await assertFails(setDoc(doc(as(MAKER), 'campaigns', 'new2'), { name: 'Theirs', ownerEmail: GM, members: [MAKER, GM] }));
  await assertFails(setDoc(doc(as(MAKER), 'campaigns', 'new3'), { name: 'Not in it', ownerEmail: MAKER, members: [GM] }));
  // on the list, but the email isn't verified
  await assertFails(setDoc(doc(as(UNV, false), 'campaigns', 'new4'), { name: 'Unverified', ownerEmail: UNV, members: [UNV] }));
});

test('someone not on the makers list cannot create a campaign, even a member of another one', async () => {
  await assertFails(setDoc(doc(as(OUT), 'campaigns', 'new5'), { name: 'Stranger', ownerEmail: OUT, members: [OUT] }));
  await assertFails(setDoc(doc(as(P2), 'campaigns', 'new6'), { name: 'P2 solo', ownerEmail: P2, members: [P2] }));
});

test('the makers list is matched in lower case, as the app saves emails', async () => {
  await assertSucceeds(setDoc(doc(as('MAKER@tasmere.test'), 'campaigns', 'new7'), { name: 'Caps', ownerEmail: MAKER, members: [MAKER] }));
});

test('without a makers list, nobody can create a campaign', async () => {
  await env.withSecurityRulesDisabled(ctx => deleteDoc(doc(ctx.firestore(), 'settings', 'creators')));
  await assertFails(setDoc(doc(as(GM), 'campaigns', 'new8'), { name: 'GM', ownerEmail: GM, members: [GM] }));
});

test('the makers list can be neither read nor changed through the app, even by someone on it', async () => {
  for (const email of [GM, MAKER, OUT]) {
    await assertFails(getDoc(doc(as(email), 'settings', 'creators')));
    await assertFails(setDoc(doc(as(email), 'settings', 'creators'), { emails: [email] }));
    await assertFails(updateDoc(doc(as(email), 'settings', 'creators'), { emails: arrayUnion(OUT) }));
    await assertFails(deleteDoc(doc(as(email), 'settings', 'creators')));
  }
  await assertFails(setDoc(doc(as(OUT), 'settings', 'other'), { emails: [OUT] }));
  await assertFails(getDoc(doc(anon(), 'settings', 'creators')));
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

test('chat, rolls, history, gm_history, ledger and handouts are append-only', async () => {
  await assertSucceeds(setDoc(sub(as(P1), 'ledger', 'e1'), packed(P1)));
  await assertSucceeds(setDoc(sub(as(P1), 'handouts', 'h1'), packed(P1)));
  for (const [coll, id] of [['rolls', 'r1'], ['chat', 'c1'], ['ledger', 'e1'], ['handouts', 'h1']]) {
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
  for (const coll of ['regions', 'biomes', 'locations', 'swarms', 'meta', 'threads', 'npcs', 'countdowns', 'rumors', 'battles']) {
    await env.withSecurityRulesDisabled(ctx => setDoc(sub(ctx.firestore(), coll, 'x'), packed(GM)));
    await assertFails(deleteDoc(sub(as(P1), coll, 'x')), `${coll}: player delete`);
    await assertSucceeds(deleteDoc(sub(as(GM), coll, 'x')), `${coll}: owner delete`);
  }
});

test('everything else is fully shared: any member creates, changes and deletes', async () => {
  for (const coll of ['stock', 'trades', 'encounters', 'journeys', 'contests', 'days', 'activities']) {
    await assertSucceeds(setDoc(sub(as(P1), coll, 'x'), packed(P1)));
    await assertSucceeds(setDoc(sub(as(P2), coll, 'x'), packed(P2)));
    await assertSucceeds(deleteDoc(sub(as(P2), coll, 'x')));
  }
});

// ------------------------------------------------------------------ the sprite pass (players/<email>)
const pass = (db, email) => doc(db, 'players', email);

test('a member writes their own pass, naming a campaign that lists them', async () => {
  // as backend.js writes it
  await assertSucceeds(setDoc(pass(as(P1), P1), { cid: CID, at: Date.now() }));
  await assertSucceeds(setDoc(pass(as(P1), P1), { cid: CID, at: Date.now() }));   // again next visit
  await assertSucceeds(getDoc(pass(as(P1), P1)));
  await assertSucceeds(setDoc(pass(as(GM), GM), { cid: CID, at: 1 }));            // the owner is a member too
});

test('a pass can\'t name a campaign you\'re not in, or one that doesn\'t exist', async () => {
  await assertFails(setDoc(pass(as(OUT), OUT), { cid: CID, at: 1 }));
  await assertFails(setDoc(pass(as(P1), P1), { cid: 'no-such-campaign', at: 1 }));
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'campaigns', 'other'), { name: 'Other', ownerEmail: MAKER, members: [MAKER] }));
  await assertFails(setDoc(pass(as(P1), P1), { cid: 'other', at: 1 }));
});

test('nobody writes or reads someone else\'s pass', async () => {
  await assertFails(setDoc(pass(as(P1), P2), { cid: CID, at: 1 }));      // P2 is a member, but it isn't P1's pass
  await assertFails(setDoc(pass(as(GM), P1), { cid: CID, at: 1 }));      // not even the owner
  await assertFails(setDoc(pass(as(OUT), P1), { cid: CID, at: 1 }));
  await env.withSecurityRulesDisabled(ctx => setDoc(pass(ctx.firestore(), P2), { cid: CID, at: 1 }));
  await assertFails(getDoc(pass(as(P1), P2)));
  await assertFails(getDoc(pass(as(GM), P2)));
  await assertFails(deleteDoc(pass(as(P1), P2)));
  await assertFails(getDocs(collection(as(P1), 'players')));            // no listing everyone's
  await assertSucceeds(deleteDoc(pass(as(P2), P2)));
});

test('a pass holds only cid and at, and cid must be text', async () => {
  await assertFails(setDoc(pass(as(P1), P1), { cid: CID, at: 1, admin: true }));
  await assertFails(setDoc(pass(as(P1), P1), { cid: 7, at: 1 }));
  await assertFails(setDoc(pass(as(P1), P1), { at: 1 }));
});

test('unverified and signed-out people can\'t write a pass', async () => {
  await assertFails(setDoc(pass(as(UNV, false), UNV), { cid: CID, at: 1 }));
  await assertFails(setDoc(pass(anon(), P1), { cid: CID, at: 1 }));
});

test('someone who left their only campaign can\'t write a new pass for it', async () => {
  await updateDoc(camp(as(P1)), { members: arrayRemove(P1), formerMembers: arrayUnion(P1) });
  await assertFails(setDoc(pass(as(P1), P1), { cid: CID, at: 1 }));
});

// ------------------------------------------------------------------ eggs and breeding (feature 32)
test('eggs and breeding checks belong to their player, like character sheets', async () => {
  for (const coll of ['eggs', 'breeding']) {
    await assertSucceeds(setDoc(sub(as(P1), coll, 'x'), packed(P1, { owner: P1 })), `${coll}: own`);
    await assertFails(setDoc(sub(as(P1), coll, 'y'), packed(P1, { owner: P2 })), `${coll}: for someone else`);
    await assertFails(setDoc(sub(as(P1), coll, 'z'), packed(P1)), `${coll}: no owner`);
    await assertSucceeds(getDoc(sub(as(P2), coll, 'x')), `${coll}: everyone reads`);
    await assertFails(setDoc(sub(as(P2), coll, 'x'), packed(P2, { owner: P2 })), `${coll}: not theirs to change`);
    await assertFails(deleteDoc(sub(as(P2), coll, 'x')), `${coll}: not theirs to delete`);
    // unlike a Pokemon, an Egg or a breeding check can't be handed to another player
    await assertFails(setDoc(sub(as(P1), coll, 'x'), packed(P1, { owner: P2 })), `${coll}: handed over`);
    await assertSucceeds(setDoc(sub(as(GM), coll, 'x'), packed(GM, { owner: P1 })), `${coll}: the owner changes it`);
    await assertSucceeds(deleteDoc(sub(as(P1), coll, 'x')), `${coll}: its player deletes it`);
    await assertFails(getDoc(sub(as(OUT), coll, 'x')), `${coll}: outsiders`);
  }
});

// ------------------------------------------------------------------ chat whispers (feature 41)
test('a player whispers to the owner in their own private collection, as themselves', async () => {
  const mine = `private_${P1}`;
  await assertSucceeds(setDoc(sub(as(P1), mine, 'w2'), packed(P1, { _chat: true, to: GM })));
  await assertSucceeds(getDoc(sub(as(GM), mine, 'w2')));                         // the owner reads it
  await assertFails(getDoc(sub(as(P2), mine, 'w2')));                            // other players don't
  await assertFails(setDoc(sub(as(P1), mine, 'w3'), packed(GM, { _chat: true })));   // not as the owner
  await assertFails(setDoc(sub(as(P1), `private_${P2}`, 'w4'), packed(P1, { _chat: true, to: P2 })));   // not into P2's
  await assertFails(setDoc(sub(as(P1), 'gm_chat', 'w5'), packed(P1)));
});

test('whispers_<email>: that player and the owner only, append-only, and only the owner deletes', async () => {
  const mine = `whispers_${P1}`;
  await assertSucceeds(setDoc(sub(as(P1), mine, 'w1'), packed(P1, { _chat: true, to: GM })));   // P1 to the GM
  await assertSucceeds(setDoc(sub(as(GM), mine, 'w2'), packed(GM, { _chat: true, to: P1 })));   // the GM to P1
  await assertSucceeds(getDoc(sub(as(P1), mine, 'w2')));
  await assertSucceeds(getDoc(sub(as(GM), mine, 'w1')));
  await assertFails(getDoc(sub(as(P2), mine, 'w1')));                                            // other players don't read it
  await assertFails(getDocs(collection(as(P2), 'campaigns', CID, mine)));
  await assertFails(setDoc(sub(as(P2), mine, 'w3'), packed(P2)));                                // or write in it
  await assertFails(setDoc(sub(as(P1), mine, 'w4'), packed(GM)));                                // not as someone else
  await assertFails(setDoc(sub(as(P1), `whispers_${P2}`, 'w5'), packed(P1)));                    // not into P2's
  await assertFails(updateDoc(sub(as(P1), mine, 'w1'), { json: '{"text":"edited"}', by: P1 }));  // no editing
  await assertFails(deleteDoc(sub(as(P1), mine, 'w1')));                                         // the player can't delete
  await assertSucceeds(deleteDoc(sub(as(GM), mine, 'w1')));                                      // the owner can
  await assertFails(getDoc(sub(as(P1), `whispers_${P1.toUpperCase()}`, 'w2')));
  await assertFails(getDoc(sub(as(OUT), mine, 'w2')));
});

test('the public chat: every member reads it, outsiders don\'t, and a message can\'t be edited', async () => {
  await assertSucceeds(getDocs(collection(as(P2), 'campaigns', CID, 'chat')));
  await assertFails(getDocs(collection(as(OUT), 'campaigns', CID, 'chat')));
  await assertSucceeds(setDoc(sub(as(P2), 'chat', 'c9'), packed(P2, { kind: 'ooc' })));
  await assertFails(updateDoc(sub(as(P2), 'chat', 'c9'), { text: 'edited', by: P2 }));
});

// ------------------------------------------------------------------ chat extras (chat-extras.js)
test('reactions: any member adds one as themselves; only they (or the owner) change or remove it', async () => {
  await assertSucceeds(setDoc(sub(as(P1), 'reactions', 'c1_0_p1'), packed(P1)));
  await assertFails(setDoc(sub(as(P1), 'reactions', 'c1_1_p2'), packed(P2)));         // not as someone else
  await assertFails(setDoc(sub(as(OUT), 'reactions', 'c1_0_out'), packed(OUT)));
  await assertSucceeds(getDocs(collection(as(P2), 'campaigns', CID, 'reactions')));
  await assertFails(getDocs(collection(as(OUT), 'campaigns', CID, 'reactions')));
  await assertFails(setDoc(sub(as(P2), 'reactions', 'c1_0_p1'), packed(P2)));         // taking over P1's
  await assertFails(deleteDoc(sub(as(P2), 'reactions', 'c1_0_p1')));
  await assertSucceeds(setDoc(sub(as(P1), 'reactions', 'c1_0_p1'), packed(P1)));       // their own, again
  await assertSucceeds(deleteDoc(sub(as(P1), 'reactions', 'c1_0_p1')));
  await env.withSecurityRulesDisabled(ctx => setDoc(sub(ctx.firestore(), 'reactions', 'c1_2_p2'), packed(P2)));
  await assertSucceeds(deleteDoc(sub(as(GM), 'reactions', 'c1_2_p2')));               // the owner tidies up
});

test("read markers: seen/<email> is written only by that person, and removed by them or the owner", async () => {
  await assertSucceeds(setDoc(sub(as(P1), 'seen', P1), packed(P1)));
  await assertSucceeds(setDoc(sub(as(P1), 'seen', P1), packed(P1, { at: 2 })));        // moving it on
  await assertFails(setDoc(sub(as(P1), 'seen', P2), packed(P1)));                      // someone else's id
  await assertFails(setDoc(sub(as(P1), 'seen', 'anything'), packed(P1)));
  await assertFails(setDoc(sub(as(GM), 'seen', P1), packed(GM)));                      // not even the owner
  await assertSucceeds(getDoc(sub(as(P2), 'seen', P1)));
  await assertFails(getDoc(sub(as(OUT), 'seen', P1)));
  await assertFails(deleteDoc(sub(as(P2), 'seen', P1)));
  await assertSucceeds(deleteDoc(sub(as(P1), 'seen', P1)));                            // turning sharing off
  await env.withSecurityRulesDisabled(ctx => setDoc(sub(ctx.firestore(), 'seen', P2), packed(P2)));
  await assertSucceeds(deleteDoc(sub(as(GM), 'seen', P2)));
});

test("a whispered handout sits in the player's private collection: theirs and the owner's only", async () => {
  await assertSucceeds(setDoc(sub(as(GM), `private_${P1}`, 'h2'), packed(GM, { owner: P1 })));
  await assertSucceeds(getDoc(sub(as(P1), `private_${P1}`, 'h2')));
  await assertFails(getDoc(sub(as(P2), `private_${P1}`, 'h2')));
  await assertFails(setDoc(sub(as(P2), `private_${P1}`, 'h3'), packed(P2)));
});

// ------------------------------------------------------------------ store.js and the rules agree
// Every collection the app uses (js/store.js), checked against what the rules should do with it.
// A collection added to store.js that isn't in one of the groups below fails the last test, so
// a new feature's collection gets a decision (and a test) before it ships.
const STORE = readFileSync(new URL('../../js/store.js', import.meta.url), 'utf8');
const RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
const listIn = (src, re) => [...src.match(re)[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
const SHARED = listIn(STORE, /export const SHARED = \[([^\]]+)\]/);
const GM_ONLY = listIn(STORE, /export const GM_ONLY = \[([^\]]+)\]/);
const OWNER_WRITES = listIn(STORE, /export const OWNER_WRITES = \[([^\]]+)\]/);
const OWNER_DELETES = listIn(STORE, /export const OWNER_DELETES = \[([^\]]+)\]/);
const GROUPS = {
  append: ['chat', 'rolls', 'history', 'ledger', 'handouts'],
  mine: ['reactions', 'seen'],
  ownerWrites: ['rules', 'marts'],
  ownerDeletes: ['regions', 'biomes', 'locations', 'swarms', 'meta', 'threads', 'npcs', 'countdowns', 'rumors', 'battles'],
  sheets: ['trainers', 'pokemon', 'eggs', 'breeding', 'notes'],
  shared: ['days', 'activities', 'stock', 'trades', 'encounters', 'journeys', 'contests'],
};

test('OWNER_WRITES and OWNER_DELETES in store.js match ownerWrites() and ownerDeletes() in the rules', () => {
  const sorted = a => [...a].sort();
  assert.deepEqual(sorted(OWNER_WRITES), sorted(listIn(RULES, /function ownerWrites\(\) \{ return coll in \[([^\]]+)\]/)));
  assert.deepEqual(sorted(OWNER_DELETES), sorted(listIn(RULES, /function ownerDeletes\(\) \{ return coll in \[([^\]]+)\]/)));
  assert.deepEqual(sorted(GROUPS.append.concat('gm_history')), sorted(listIn(RULES, /function appendOnly\(\) \{ return coll in \[([^\]]+)\]/)));
  assert.deepEqual(sorted(GROUPS.sheets), sorted(listIn(RULES, /function sheets\(\) \{ return coll in \[([^\]]+)\]/)));
});

test('every collection in store.js is in exactly one group of these tests', () => {
  const grouped = Object.values(GROUPS).flat();
  assert.deepEqual(SHARED.filter(c => !grouped.includes(c)), [], 'a shared collection with no group here: decide its rules and add it');
  assert.deepEqual(grouped.filter(c => !SHARED.includes(c)), [], 'a group here names a collection store.js no longer has');
  assert.equal(new Set(grouped).size, grouped.length, 'a collection in two groups');
  assert.ok(GM_ONLY.every(c => c.startsWith('gm_')), 'owner-only collections are named gm_');
});

test('the rules\' known collections are exactly SHARED in store.js', () => {
  const sorted = a => [...a].sort();
  assert.deepEqual(sorted(listIn(RULES, /function known\(\) \{ return gmOnly\(\) \|\| isPrivate\(\) \|\| coll in \[([^\]]+)\]/)), sorted(SHARED));
});

test('nobody creates a document in a collection the app doesn\'t use', async () => {
  await assertFails(setDoc(sub(as(P1), 'junk', 'x'), packed(P1)), 'player, unknown collection');
  await assertFails(setDoc(sub(as(GM), 'junk', 'x'), packed(GM)), 'owner, unknown collection');
  await assertSucceeds(setDoc(sub(as(GM), 'gm_anything', 'x'), packed(GM)), 'owner, a gm_ collection');
});

test('every owner-only collection in store.js is closed to players, and open to the owner', async () => {
  for (const coll of GM_ONLY) {
    await env.withSecurityRulesDisabled(ctx => setDoc(sub(ctx.firestore(), coll, 'seed'), packed(GM)));
    await assertFails(getDoc(sub(as(P1), coll, 'seed')), `${coll}: player read`);
    await assertFails(getDocs(collection(as(P1), 'campaigns', CID, coll)), `${coll}: player list`);
    await assertFails(setDoc(sub(as(P1), coll, 'p'), packed(P1)), `${coll}: player create`);
    await assertFails(deleteDoc(sub(as(P1), coll, 'seed')), `${coll}: player delete`);
    await assertSucceeds(getDoc(sub(as(GM), coll, 'seed')), `${coll}: owner read`);
    await assertSucceeds(setDoc(sub(as(GM), coll, 'o'), packed(GM)), `${coll}: owner create`);
  }
});

test('every shared collection in store.js: members read it, outsiders don\'t, and deletes follow its group', async () => {
  for (const coll of SHARED) {
    const group = Object.keys(GROUPS).find(g => GROUPS[g].includes(coll));
    await env.withSecurityRulesDisabled(ctx => setDoc(sub(ctx.firestore(), coll, 'seed'), packed(P1, { owner: P1 })));
    await assertSucceeds(getDoc(sub(as(P2), coll, 'seed')), `${coll}: member read`);
    await assertFails(getDoc(sub(as(OUT), coll, 'seed')), `${coll}: outsider read`);
    await assertFails(setDoc(sub(as(OUT), coll, 'o'), packed(OUT, { owner: OUT })), `${coll}: outsider create`);
    // P2 deleting P1's document: only in the fully shared collections
    if (group === 'shared') await assertSucceeds(deleteDoc(sub(as(P2), coll, 'seed')), `${coll}: player delete`);
    else await assertFails(deleteDoc(sub(as(P2), coll, 'seed')), `${coll}: player delete`);
    // the owner can delete from every one of them (append-only ones too, when a campaign goes)
    await env.withSecurityRulesDisabled(ctx => setDoc(sub(ctx.firestore(), coll, 'seed2'), packed(P1, { owner: P1 })));
    await assertSucceeds(deleteDoc(sub(as(GM), coll, 'seed2')), `${coll}: owner delete`);
  }
});
