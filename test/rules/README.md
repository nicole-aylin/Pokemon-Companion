# Security rules tests

Tests of `firestore.rules` and `storage.rules` (in `app/`) against the Firebase emulators, which
run the real rules engine on this PC. Nothing touches the live project: the tests use a demo
project (`demo-tasmere`) with made-up people.

## Running them

Needs Node and Java 11 or later (firebase-tools 13; version 14 and later need Java 21).

```powershell
cd app\test\rules
npm install        # once
npm test
```

The first run downloads the emulators (about 60 MB). A test run takes about ten seconds.

At the very end, the emulator may print `Unexpected rules runtime error ... NullPointerException`.
That's the rules engine shutting down and doesn't mean a test failed. The `pass` and `fail` counts
above it are what count.

On Windows the Firestore emulator keeps running after the tests, which would block the next run
("port taken"). `stop-emulator.js` stops it before and after each run. It only touches the
emulator for the `demo-tasmere` test project.

## What they cover

- `firestore.test.js`: the campaign record (reading, the campaign list query, creating, owner
  changes, joining by invite link, leaving, deleting), and inside a campaign: `gm_` and `private_`
  collections, `rules` and `marts`, the `by` check, the append-only collections, character
  sheets and trades, shared notes, owner-only deletes from the world and story, and the fully
  shared collections. Nobody can create a document in a collection the app doesn't use, and the
  rules' list of known collections (`known()`) must match `SHARED` in `js/store.js`.
- `firestore.test.js` also covers the campaign makers list (`settings/creators`: who can create
  campaigns, and that nobody can read or change the list through the app) and the sprite pass
  (`players/<email>`: only your own, only naming a campaign that lists you, only `cid` and `at`).
- `firestore.test.js` also covers eggs and breeding checks (owned like character sheets, but never
  handed to another player) and chat whispers (a player's go in their own `private_` collection,
  as themselves).
- `firestore.test.js` reads `js/store.js` and checks it against the rules: `OWNER_WRITES`,
  `OWNER_DELETES`, the append-only and character-sheet lists match the rules' own lists; every
  `gm_` collection is closed to players; and every shared collection is read by members only, with
  deletes as its group allows. A collection added to `store.js` that isn't in one of the test's
  groups (`GROUPS`) fails, so a new feature's collection gets its rules decided before it ships.
- `storage.test.js`: the sprite bucket, with the Firestore emulator alongside, because the Storage
  rules read the sprite pass: a member with a valid pass can read sprites; no pass, a forged pass,
  a pass for a campaign you left (or that dropped you, or was deleted), an unverified email or no
  sign-in can't. Nobody writes, and nothing outside `sprites/` is open.
- `storage.test.js` also covers trainer sprites (`trainers/<campaign>/<trainer>/sprite.webp`): the
  campaign's members read them (no sprite pass needed); only the trainer's player or the campaign
  owner uploads or removes one, and only in a campaign they're still in; an upload must be
  `image/webp` and at most 100 KB; and nothing but `sprite.webp`, with no deeper folders.

The Firestore emulator can say it's ready a moment before it accepts rules on Windows
(`ECONNRESET`), so `firestore.test.js` retries loading them for up to 15 seconds.

When you change a rule, change or add the test for it, and keep `OWNER_WRITES` and
`OWNER_DELETES` in `js/store.js` in step with the rules.

`app/firebase.json` points the emulators at the rules files. It's there because the emulators
only load rules from the folder their config is in.
