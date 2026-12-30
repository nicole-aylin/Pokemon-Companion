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
  shared collections.
- `storage.test.js`: the sprite bucket (verified sign-in to read, no writes, nothing outside
  `sprites/`).

When you change a rule, change or add the test for it, and keep `OWNER_WRITES` and
`OWNER_DELETES` in `js/store.js` in step with the rules.

`app/firebase.json` points the emulators at the rules files. It's there because the emulators
only load rules from the folder their config is in.
