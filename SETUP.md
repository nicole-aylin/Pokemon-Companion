# Tasmere Companion: setup

The app is plain HTML and JavaScript, with no build step. It runs in two modes:

- **This browser only.** This is the mode until Firebase is set up. Campaigns are saved in the browser's local storage, so nobody else can see them. It's good for solo play and for trying the app out.
- **Shared.** Once `js/firebase-config.js` has your Firebase settings, players sign in with Google and see each campaign in real time. Sign-in and Firestore fit in Firebase's free amounts, with no Cloud Functions. The one exception is the sprites' private Storage bucket, which needs the pay-as-you-go **Blaze** plan but stays within its free amounts (see "Where the sprites live").

## Run it on this computer

```powershell
python app/tools/serve.py
```

Then open http://127.0.0.1:8765. On this computer the app runs in this-browser-only mode, with no sign-in and nothing read from Firebase, so trying out a change never uses the daily read limit. To use the real campaigns here, add `?live` (http://127.0.0.1:8765/?live), and the app asks you to sign in. (`?local` still works, and the hosted app always uses Firebase.) Use this script, not `python -m http.server`: on many Windows PCs Python's built-in server sends `.js` files as plain text, and the browser won't run them.

## The rules data

The app's website carries no rules data, not even the names. The dex, moves, abilities, items, archetypes and apps are kept inside each campaign, where only its members can read them and only the owner can change them.

To make the file, run:

```powershell
python app/tools/build_data.py
```

This reads every table in `Rules/Data/`, plus the RPG Sage roll tables in `RPG-Sage-Macros/Encounters.md` and `Item-Tables.md` (Who, What, Where, Why, Reaction, Interesting Item and the item tables it names, Pickup), and writes `App-Import/rules-data.json` (about 2 MB). A Sage table is broken if its numbers skip or overlap, or a result says "roll X" for a table that doesn't exist. The script checks every table first and writes nothing if a table is broken. It tells you the file, section and row to fix. Sections whose heading says "GM-only" are left out, because every member of a campaign can read the data.

To load it into a campaign, pick the file on the **Setting** step of **New campaign**, or use **Load rules data…** on the campaign's card, or use the Rules screen of a campaign that has none yet. Each campaign card shows when its rules data was built. After you change a rules file, run the script again and load the new file into each campaign that should have the change. **Copy setup** copies the rules data too.

`App-Import/` is outside `app/`, so neither file in it is ever published with the app.

## Build the Tasmere region import

The first Tasmere campaign imports its towns, routes, places and biomes from one file:

```powershell
python app/tools/build_region.py
```

This reads `Setting/Region-Gazetteer.md`, `Setting/Biome-Encounters.md`, `Setting/Nearby-Locations.md` and the route, railway and ferry lists in `Setting/build_region_map.py`. It writes `App-Import/tasmere-region.json`. Rerun it after you change any of those files.

The file holds GM-only material (real-world bases, hooks, hideouts, hidden places), so it's written outside `app/` and never published. In the app, pick it on the **Region** step of **New campaign**. Places the player map hides, and all villain hideouts, start hidden from players. Each place's "Based on" note, hooks and GM notes go to the owner-only GM notes.

To bring it into a campaign you already have (after you change the Setting files, for example), the owner opens **Campaigns**, picks the campaign, and clicks **Import…** on its **Region** tile. The campaign doesn't need to be open. Regions and biomes match by name, and places and routes by kind and name, hidden or not. One the campaign already has is kept, with only its empty fields filled in from the file, so nothing you've typed, revealed or hidden changes. A biome whose wild list you've filled keeps it. Anything new comes in as it would in a new campaign. Tick **Replace travel times you've already set** to take every route's travel time from the file, for when you've changed a distance in the Gazetteer. A place you've renamed in the app doesn't match, so it comes in a second time under its file name.

## Build the Tasmere map

The **World → Map** screen shows the player map with every town, place, route, railway and ferry lane on it tappable. To make its files, run:

```powershell
python app/tools/build_map.py
```

This reads `Setting/build_region_map.py` and the player map `Setting/Region-Map-Network.png`, and writes two files:

- `app/assets/tasmere-map.webp`: the player map image (about 500 KB). It's published with the app, which is fine because the player map already leaves hidden places off.
- `App-Import/tasmere-map.json`: where each place and route sits on the image. It names hidden places, so it's written outside `app/` and never published.

Build the region import first: the map file matches places by the names in `App-Import/tasmere-region.json`. If you change the map script, rebuild the player map first (`python Setting/build_region_map.py network`), then this, so the image and the positions agree.

In the app, the owner opens **World → Map**, picks **Load map positions…** and chooses `App-Import/tasmere-map.json`. Each position is saved on its place's own record, so a hidden place's position stays hidden from players until you reveal the place. A revealed place that the image doesn't show gets a pin drawn by the app. Load the file again whenever you rebuild it.

The map library (Leaflet 1.9.4) loads from unpkg.com the first time the Map screen opens. After that the app keeps a copy for offline use.

## Build the Tasmere NPC and rumor import

```powershell
python app/tools/build_story.py
```

This reads `Setting/Local-NPCs.md`, `Setting/Gym-Leaders.md` and `Setting/Villain-Teams.md`, plus the rumours named in `Setting/Region-Gazetteer.md` and `Setting/Local-NPCs.md` (a list in the script: it stops if the setting no longer says them). It writes `App-Import/tasmere-story.json`: 75 NPCs, 2 villain factions and 8 rumors. Like the region file, it holds GM-only material, so it's written outside `app/`.

In the app, the owner loads it on **Story → People → Import NPCs and rumors**. Import the region first, so each NPC and rumor links to its town. Everything new starts hidden from players. NPCs and factions you already have (by name) are kept, with only their empty fields filled in. Each NPC's "Based on" and hooks go to the owner-only GM notes.

## Build the sprites

```powershell
python app/tools/build_sprites.py
```

Needs Pillow (`pip install pillow`). This gives a sprite to **every species with art**, in either dex (`Rules/Data/TM-Dex.md` or `Rules/Data/Pokedex.md`): custom species, canon species and Tasmere's regional forms. It takes the image from `Art/Pokemon/`: the species' name for a species (`Albuff.png`, `Gyarados.png`), `<Species>_Regional` or `<Species>_<FormName>_Regional` for a regional form (`Gyarados_Regional.png`, `Chatot_Galah_Regional.png`), and `<Species>_<FormName>` for another form (`Oricorio_Baile.png`). A form never borrows its species' plain image: `Gyarados (Regional)` with no `Gyarados_Regional.png` shows its initial, not the canon Gyarados. The script lists the Tasmere dex species with no art, and any image that matches no species (often a misspelt file name). Then it makes a white background transparent, trims and squares it, and saves a 256px copy in `app/assets/sprites/`. The full-size art stays in `Art/`, outside the app. A species whose male and female look different can have `<name>_male` and `<name>_female` images (such as `Kakaplume_male.png`): each Pokemon then shows the one for its gender, and the male one until its gender is set. It also writes `js/sprite-index.js`, the list of species that have a sprite. Only new and changed art is processed (it keeps track in `Art/.sprite-build.json`), so a rerun takes seconds; `--all` remakes every sprite.

Sprite files are named by a code made from the species name, so the app's code doesn't list the species.

The app shows the sprite in place of the type-coloured initial on team tiles, the Pokemon sheet, battles, wild encounters, breeding and trades. A species with no sprite, or a sprite that can't load, shows the initial as before. To take every sprite down, make `js/sprite-index.js` an empty list (`export const SPRITES = {};`) and commit it.

Run it again after adding or changing art, then run `python app/tools/upload_sprites.py` and commit `app/js/sprite-index.js`.

### Where the sprites live (private)

The images are **not** published with the site: `.gitignore` keeps `app/assets/sprites/` out of git. They live in a private Cloud Storage bucket that only your players can read (people in one of your campaigns: see the player pass below), set by `SPRITE_BUCKET` in `js/firebase-config.js`. Each player's browser downloads each sprite once and keeps it (it works offline after that), and fetches it again only when the art changes. With `SPRITE_BUCKET` empty, or in `?local` mode, the app reads `app/assets/sprites/` instead, so sprites show on this PC and nowhere else.

For adding, changing or removing sprites later, see [SPRITES.md](SPRITES.md).

Setting up the bucket (once):

1. **Blaze plan.** Cloud Storage needs it. Firebase console → gear → **Usage and billing** → **Modify plan** → Blaze. Then in the Google Cloud console → **Billing** → **Budgets & alerts**, add a budget (say AU$2 a month) so you get an email if anything ever costs money. Sign-in and Firestore stay within their free amounts as before.
2. **The bucket.** Firebase console → **Storage** → **Get started**. Firebase names the bucket itself (`pokemon-companion-381bf.firebasestorage.app`); that's fine. When it asks for the location, choose **US-CENTRAL1** (Storage's free amounts only apply in `us-central1`, `us-east1` and `us-west1`; the rest of the project stays in Melbourne, and the location can't be changed later). Start in **production mode**: step 3 replaces its rules.
3. **The rules.** Publish `app/firestore.rules` first (it allows the player pass), then **Storage → Rules**, paste `app/storage.rules`, and **Publish**. The first time, the console asks to let Storage read Firestore: allow it, or every sprite is refused.
4. **The app.** Put the bucket's name in `SPRITE_BUCKET` in `js/firebase-config.js`, without `gs://`: `pokemon-companion-381bf.firebasestorage.app`.
5. **The Google Cloud CLI.** Install it from https://cloud.google.com/sdk/docs/install (it doesn't need Node), then sign in as the account that owns the project: `gcloud auth login`.
6. **Upload.** `python app/tools/upload_sprites.py`. It sets the bucket's CORS from `app/cors.json` (the addresses the app may read from and upload to the bucket from) and copies the sprites up. If the app ever runs at another address, add it to `cors.json` and run this again.
7. Commit and push. Players see the sprites the next time they open the app.

**Trainer sprites (uploads).** Players can upload a sprite for their own trainer from the Team screen (tap the square beside the trainer's name). It goes in the same bucket, as `trainers/<campaign>/<trainer>/sprite.webp`. `storage.rules` lets the campaign's members read it, and only the trainer's player or the campaign owner change it. An upload must be WebP and at most 100 KB; the app also insists on 256 × 256 pixels, like the Pokemon sprites. `upload_sprites.py` only touches `sprites/`, so it never removes these. After updating the app to this version:
1. Paste `app/storage.rules` into **Storage → Rules** again and **Publish**.
2. Run `python app/tools/upload_sprites.py` once, so the bucket's CORS (`app/cors.json`) allows uploads as well as downloads.

In this-browser-only mode the sprite is kept in the trainer's record instead, so it stays in that browser.

**NPC sprites (uploads).** Any member can upload a sprite for an NPC from its page on the Story screen (tap the square beside the NPC's name), as any member can change an NPC. It goes in the bucket as `npcs/<campaign>/<npc>/sprite.webp`, with the same rules as a trainer sprite: WebP, at most 100 KB, 256 × 256 pixels. Deleting an NPC leaves its file in the bucket, so undoing the delete from History brings the sprite back too; deleting the campaign removes it. After updating the app to this version, paste `app/storage.rules` into **Storage → Rules** again and **Publish**.

**The player pass.** Storage rules can't look through campaigns, so after sign-in the app writes a small Firestore document, `players/<your email>`, naming one campaign you're in. The Firestore rules only accept it if that campaign really lists you, and the Storage rules only hand out a sprite if your pass names a campaign that still lists you. It's rewritten on every visit, so someone who leaves every campaign loses access the next time they open the app (or straight away, if the campaign named on their pass drops them). Someone in no campaign sees initials instead of sprites.

If a sprite shows only its initial on the published app, open the browser's console (F12): `storage/unauthorized` means the rules aren't published on that bucket, that Storage wasn't allowed to read Firestore, or that this person is in no campaign. A `player pass` warning means the Firestore rules aren't published yet. A CORS error means `cors.json` doesn't list the address.

## Turn on sharing (Firebase, free Spark plan)

1. Go to https://console.firebase.google.com and click **Add project**. You can leave Google Analytics off.
2. In **Build → Authentication → Sign-in method**, turn on **Google**.
3. In **Build → Firestore Database**, click **Create database**. Choose a location near you and start in **production mode**.
4. In **Firestore → Rules**, paste the whole of `app/firestore.rules` and click **Publish**. Do this again whenever `firestore.rules` changes.
5. In **Project settings → Your apps**, add a **Web app**. You don't need Firebase Hosting. Copy the `firebaseConfig` values into `app/js/firebase-config.js`. Paste only the values between the braces, and keep the file's `export const FIREBASE_CONFIG =` line: the app can't read the console's `const firebaseConfig =` form.
6. In **Authentication → Settings → Authorized domains**, add the domain the app will be hosted on (for example `yourname.github.io`). `localhost` is already listed.
7. Set up Google's sign-in button. Firebase's own sign-in pop-up breaks in many browsers when the app isn't hosted on Firebase (the pop-up closes and nothing happens), so the app uses Google's button instead:
   - In **Authentication → Sign-in method → Google**, open **Web SDK configuration** and copy the **Web client ID** (it ends in `.apps.googleusercontent.com`). Paste it into `GOOGLE_CLIENT_ID` in `app/js/firebase-config.js`.
   - In the Google Cloud console (https://console.cloud.google.com, same project), go to **APIs & Services → Credentials** and open that client ("Web client (auto created by Google Service)"). Under **Authorized JavaScript origins**, add every address the app runs on: `https://yourname.github.io`, and `http://localhost:8765` and `http://localhost` for testing. Click **Save**. It can take a few minutes to start working.
8. Make the campaign makers list (below), with at least your own email on it. Without it, nobody can make a campaign.

### Who can make campaigns

Anyone with a Google account can sign in, so the rules only let people on a list make campaigns. Otherwise a stranger could use up the project's free daily limits. Everyone else can still join a campaign by invite link.

The list is one document, kept in the Firebase console (the app can't read or change it):

1. In **Firestore Database → Data**, click **Start collection** (or **+ Add collection** if you already have campaigns). Collection ID: `settings`.
2. Document ID: `creators`.
3. Add a field: name `emails`, type **array**. Add one **string** item per person, in lower case: your own email first, then each player who should be able to make their own (solo) campaigns.
4. Click **Save**.

To let someone else make campaigns later, open `settings → creators` and add their email to `emails`. It works straight away: there's nothing to republish. Someone who isn't on the list gets a message saying so when they try.

The config values aren't secret: anyone can see them in a web page. Access is controlled by sign-in and the rules:

- Only people on the campaign makers list (`settings/creators`) can make a campaign.
- Only people in a campaign's **People** list can open it, and only the owner can change that list.
- Collections whose names start with `gm_` are owner-only.
- `private_<email>` collections belong to that player, and the owner can read them too.
- Character sheets (trainers and Pokemon) can be read by every member, and changed only by the player they belong to and by the owner.
- The inventory ledger can't be edited or deleted. Undoing an entry adds a reversing entry.
- Rolls and history can't be edited or deleted.

Local-mode campaigns don't move to Firebase on their own. To bring one across, download a backup in local mode, then use **Restore from backup** after signing in.

## Hosting

The app is published with GitHub Pages from this repository's `main` branch, at https://nicole-aylin.github.io/Pokemon-Companion/. (Node isn't installed on this PC, so the Firebase CLI isn't available.)

### Updates showing straight away

GitHub Pages tells browsers to keep each file for 10 minutes, so after a push a refresh could still show the old app. To stop that, `tools/stamp.py` gives every script and the stylesheet an address with a fingerprint of its contents (`js/days.js?v=…`), through an import map in `index.html`. When a file changes, so does its address, and browsers fetch the new one.

- A git pre-commit hook (`tools/hooks/pre-commit`) runs the stamp and adds `index.html` to every commit, so there's nothing to remember. It was turned on with `git config core.hooksPath tools/hooks`; run that again in a fresh clone.
- Committing from somewhere the hook doesn't run (GitHub's website)? Run `python tools/stamp.py` first, then commit `index.html` too.
- `index.html` itself can still be kept for up to 10 minutes on a normal visit. A refresh fetches it again, and then everything that changed comes with it.

## Backups

**Download backup** on a campaign card saves everything in it as one JSON file. **Restore from backup** always makes a new campaign and never overwrites one. Download a backup about once a week.

## Files

| Path | What it is |
| --- | --- |
| `index.html`, `css/app.css` | Page and styles (phone first; bottom tabs under 720px wide) |
| `js/app.js` | Shell: sign-in, campaign list, routing between views |
| `js/backend.js` | Storage: this-browser-only and Firebase, with the same interface |
| `js/store.js` | The open campaign: live data, history, undo, backup |
| `js/dice.js` | Dice rules: exploding dice, Advantage and Disadvantage, Honour rerolls |
| `js/rules.js` | Loads the rules data into a campaign, and searches it |
| `js/region.js` | Region builder rules: the campaign's dex, wild Pokemon markers and checks, region import |
| `js/characters.js` | Character rules: trainer and Pokemon stats, Health, EXP, natures, generation rolls, archetype checks, the inventory ledger |
| `js/days.js` | Calendar and day rules: dates and seasons, day types, Training and Care Days, Battle EXP, rest, rations, Fatigue, evolution checks, the day-end message |
| `js/legendkeeper.js` | LegendKeeper calendar sync: finds the calendar, reads and moves Today, adds and removes day events |
| `js/marts.js` | Pokemarts: the regional list and its default, town changes, rolling a week's stock, the restock |
| `js/trades.js` | Trading: offers, checks, the ledger entries, moving Pokemon, trade evolution flags |
| `js/encounters.js` | Encounters, catching and loot: the Sage roll tables, Who columns, difficulty bands, wild picks, ball dice, catch modifiers and odds |
| `js/story.js` | Threads, NPCs and factions, attitudes, faction countdowns |
| `js/people.js` | NPC and rumor lists: the NPC and rumor generators and their tables, trainer teams, drawing a rumor, the NPC and rumor import |
| `js/views/*.js` | One file per screen |
| `js/breeding.js`, `js/recap.js` | Breeding, Eggs and Pokemon prices (feature 32); the daily recap (feature 22) |
| `sw.js` | The offline copy of the app (feature 25), and opening the app from an alert's notification |
| `js/alerts.js` | Alerts: unread chat, trades to answer and quiet battle turns, the strip above the screen and notifications |
| `tools/discord_alerts.py` | The same alerts as Discord pings, run every 30 minutes by `.github/workflows/discord-alerts.yml` |
| `tools/build_data.py` | Turns `Rules/Data/*.md` tables and the Sage roll tables into `App-Import/rules-data.json` |
| `tools/build_region.py` | Builds the Tasmere region import (`App-Import/tasmere-region.json`) |
| `tools/build_story.py` | Builds the Tasmere NPC and rumor import (`App-Import/tasmere-story.json`) |
| `tools/serve.py` | Local test server |
| `tools/stamp.py` | Stamps `index.html` with each file's fingerprint, so updates show straight away |
| `tools/hooks/pre-commit` | Runs `tools/stamp.py` on every commit |
| `tools/tests/` | Tests of the Python tools, and checks that the real rules and Setting files still build: `python -m unittest discover -s app/tools/tests` (from the PokemonTTRPG folder) |
| `test/dice.html` | Dice tests: open http://127.0.0.1:8765/test/dice.html |
| `test/marts.html` | Mart and trade tests: open http://127.0.0.1:8765/test/marts.html |
| `test/encounters.html` | Encounter, catch and loot tests: open http://127.0.0.1:8765/test/encounters.html |
| `test/region.html` | Region import into a campaign that has one: open http://127.0.0.1:8765/test/region.html |
| `test/people.html` | NPC and rumor tests: open http://127.0.0.1:8765/test/people.html |
| `test/breeding.html` | Breeding, price and recap tests: open http://127.0.0.1:8765/test/breeding.html |
| `test/characters.html` | Trainer and Pokemon rules, ledger tests: open http://127.0.0.1:8765/test/characters.html |
| `test/days.html` | Calendar, EXP, Care, evolution, rations and rest tests: open http://127.0.0.1:8765/test/days.html |
| `test/catching.html` | Throw a Ball dialog tests: open http://127.0.0.1:8765/test/catching.html |
| `test/oracle.html` | Oracle tests: open http://127.0.0.1:8765/test/oracle.html |
| `test/emoji.html` | Chat emoji tests (faces and :codes:): open http://127.0.0.1:8765/test/emoji.html |
| `test/chat-extras.html` | Chat reactions, read markers, pinned scene and handout tests: open http://127.0.0.1:8765/test/chat-extras.html |
| `test/housekeeping.html` | Old chat and roll clean-up and battle shrinking tests: open http://127.0.0.1:8765/test/housekeeping.html |
| `test/rules.html` | Rules lookup (load, search, rules file) tests: open http://127.0.0.1:8765/test/rules.html |
| `test/activities.html` | Recording days (EXP, Care, trainer battle funds, Travel Days) tests: open http://127.0.0.1:8765/test/activities.html |
| `test/story.html` | Thread, NPC attitude and faction countdown tests: open http://127.0.0.1:8765/test/story.html |
| `test/weather.html` | Party place, climate and day-weather tests: open http://127.0.0.1:8765/test/weather.html |
| `test/alerts.html` | Alert tests (unread chat, trades, battle turns, meta/turns): open http://127.0.0.1:8765/test/alerts.html |
| `test/store.html` | Campaign store (history, undo, chat, backups) tests: open http://127.0.0.1:8765/test/store.html |
| `test/legendkeeper.html` | LegendKeeper calendar sync tests, against a fake API: open http://127.0.0.1:8765/test/legendkeeper.html |
| `test/sprites.html` | Sprite and upload tests (runs in `?local` mode): open http://127.0.0.1:8765/test/sprites.html |
| `test/ui.html` | Escaping, Markdown (no markup gets through), dialogs and toasts: open http://127.0.0.1:8765/test/ui.html |
| `test/backend.html` | Cleaning incoming documents, and this-browser-only storage (runs in `?local` mode, then puts this browser's app data back): open http://127.0.0.1:8765/test/backend.html |
| `test/screens.html` | Opens every screen and pop-up of the real app with a throwaway campaign and checks none breaks (runs in `?local` mode, then puts this browser's app data back; close other tabs of the app first): open http://127.0.0.1:8765/test/screens.html |
| `test/flows/` | Button tests: each page runs the real app in `?local` mode with a throwaway campaign and a tiny made-up rules set (`rules-fixture.js`, Standard setting only), clicks through its screens as a player would and checks what each button saves, then puts this browser's app data back. Close other tabs of the app first. `harness.js` is the shared helper for writing more |
| `test/flows/team.html` | Team: Health, Friendship, EXP, Rank up, box and team, Add a Pokemon, Release, New trainer, Fame, stat rolls, Pokedex: open http://127.0.0.1:8765/test/flows/team.html |
| `test/flows/bag.html` | Bag and Breeding: Use and +1, Gain, Spend, Give, Stash, Undo, found and bought Eggs, hatching, the weekly breeding check: open http://127.0.0.1:8765/test/flows/bag.html |
| `test/flows/calendar.html` | Calendar, Notes and Travel: events, weather, spending a day, ending a day and undoing it, setting the date, the recap, notes (new, tags, private, delete), the weather on Travel: open http://127.0.0.1:8765/test/flows/calendar.html |
| `test/flows/battle.html` | Battles and Contests: starting a battle, Health, turns and rounds, ending it with Battle EXP, reopening and deleting; a new contest and its Talent Round: open http://127.0.0.1:8765/test/flows/battle.html |
| `test/flows/world.html` | Region, Story, Rumors, Random NPC, Marts and Trades: places (GM notes and hidden ones kept from players), threads, NPCs, rumors, offering, accepting and declining trades: open http://127.0.0.1:8765/test/flows/world.html |
| `test/flows/campaigns.html` | Campaigns, History and the pop-ups: rename, options, archive, close and open, undo, the dice, the oracle, the rules lookup and the chat: open http://127.0.0.1:8765/test/flows/campaigns.html |
| `test/flows/storage.html` | Keeping stored data small: the GM's tidy on opening (old chat and rolls already on Discord, finished battles to one line), History's Load older and clear-out, the Bag's opening balance, the day end's undo record and Discord post (with a slow-down from Discord), chat emoji and stickers: open http://127.0.0.1:8765/test/flows/storage.html |
| `firestore.rules` | Firestore security rules to paste into the console |
| `firestore.indexes.json` | Turns off indexing of the `json` field, to save storage (see "Firestore index exemption") |

## The calendar and ending a day

The in-game date is kept in the campaign (`meta/calendar`), so any player can end a day. **End the day** on the Calendar screen rests everyone overnight, subtracts rations (each trainer's Pokemon food, then the party stash's), recharges Tera Orbs (in campaigns with Terastallization turned on), ends Asleep and Frozen, moves the date on, and rolls the weekly swarm die on Mondays. The latest day end can be undone from the Calendar screen.

Only a sheet's player and the campaign owner can change it. When a player ends the day, the rest for other players' trainers waits on the Calendar screen until their player (or the owner) applies it.

**Discord:** with Discord sync turned on for a campaign, the owner pastes the channel's webhook URL into the End the day dialog once. It's saved in that browser only, never in the campaign. The app then posts the day-end message itself, followed by that day's roll log (everyone's rolls with the in-game date of the day that ended, oldest first; rolls replaced by an Honour reroll are struck through). A long log goes as one message with a text file attached. On other devices, the message is shown to copy.

**LegendKeeper:** turn it on in the campaign's **Options** (or the Sync step of New campaign), and give the calendar's name (for the Wednesday game, `Campaign Calendar`). Give the world or folder it's in (`Pokemon (Wed)`) only if more than one resource has that name. The calendar is a LegendKeeper timeline with a **Current Date** lane holding one event named **Today**, and an **Events** lane. The owner pastes a LegendKeeper API key (Project Settings → Developers → API Keys) into the End the day dialog once. Like the webhook, it's saved in that browser only.

With the key on the owner's device:

- **End the day** first checks the app's date against Today in LegendKeeper, and offers to switch to LegendKeeper's date if they differ.
- After the day ends, the day's events go to the Events lane on the day that ended, and Today moves to the new day. The app then reads Today back to check it moved. The Discord message and roll log are posted before this sync, so a LegendKeeper failure or a LegendKeeper call that hangs (it gives up after 20 seconds) never holds them back.
- **Undo that day end** removes those events and moves Today back. A Discord post can't be undone, so delete it in Discord if it should go.
- **Set the date** can move Today too.

If a player ends the day, or the sync fails, the owner's Calendar shows "LegendKeeper isn't synced" with **Sync now**. A retry doesn't add the events twice.

LegendKeeper's API won't let a browser edit an event (it blocks PATCH from web pages, and refuses PUT on events). So the app moves Today by adding a new Today event, then deleting the old one. Today gets a new event id each time, and anything that finds it should look it up by name in the Current Date lane. The day's events are added without links to LegendKeeper pages; add a link by hand where one matters. Players can see both lanes, so keep NPC plans and encounters out of a day's events.

## Pokemarts

The **Marts** screen lists every town with a Pokemart (a town or city whose Pokemart service isn't turned off on the Region screen).

- **The regional list** (Marts → Regional list) gives each item a weight (how often it comes up; 0 never), a quantity range, and whether it's **Always** in stock. Always items are on every shelf with no limit. Each week a mart also draws **Items a week** different items by weight. Prices come from the setting's item list. ⚠️ The rules have no mart list, so the default (made on the Marts step of New campaign, or with **Fill from the item list**) is the app's own starting point: Pokeball, Potion, Rations and Pokefood (Basic) always, and medicine, balls, gear and the other shop sections drawn by weight, cheaper items more often. Change it to suit the campaign.
- **A town's changes** are on its mart page: add an item (a coastal town's Dive Balls), remove one, or change its weight, quantity or price. They're saved on the town, so a hidden town's changes stay hidden.
- **The restock** happens when **End the day** moves the calendar from Sunday to Monday. Every mart that has no stock for the new week rolls one, and the roll log records it. The latest day end's undo takes the restock back, except at marts someone has bought from since. A mart with no stock this week (a new campaign, or a date set by hand) offers **Roll this week's stock**.
- **Buying** takes the item off the shelf and writes it, and its cost, to the buyer's Bag. Undoing the purchase in the Bag puts it back on the shelf. Past weeks stay viewable from the week picker.
- Hidden towns' marts are stored owner-only (`gm_stock`). When a player ends the day, only the marts players can see restock. The owner's Marts screen offers to roll the hidden ones.

## Trading

**Trade with someone…** on a trainer's Bag, or **New trade** on the Trades screen. A trade can include Pokemon, items and money, with another trainer or with an NPC.

- Offering is the first side's confirm. The other trainer's player (or the campaign owner) accepts or declines on the Trades screen, and the offering player can withdraw it until then. The app checks both sides still have what they're giving.
- On acceptance, items and money move at once, recorded in both Bags as "traded". These entries are undone by trading back, not with Undo. Each Pokemon's sheet moves to its new trainer's team (or box, if the team is full), and goes in their Pokedex as caught.
- A player's device can only change their own sheets, so the accepting player's device moves their own Pokemon. The other side's Pokemon move the next time that player opens the campaign. The owner's device moves everything at once.
- **With an NPC**, the player's confirm makes the trade. Pokemon given to the NPC leave the campaign (the History screen can bring a sheet back). Pokemon from the NPC get new sheets with the Rules/04 rolls, logged.
- 🏠 Companion Points after a trade (Rules/03): a Pokemon with Rage or Fear keeps all of it. Any other has 1 Friendship, including a Pokemon from an NPC.
- ⚠️ **Trade evolutions:** the dex writes these as "Evolution Rock/Machine", which no rule or item list defines. When a Pokemon with one changes hands, the trade is flagged, and the table decides whether the trade counts.

## Encounters, catching and loot

The **Wild** screen (`#encounters`). It needs rules data built on or after 29 Dec 2026, which has the roll tables: rebuild it and load it into each campaign again.

- **Roll** (owner only): pick a route or biome and the party, then **Roll an encounter**: the DC check (the route's DC, else the campaign's, 15 by default), Who (d12), What, Where, Why and Reaction (d10 each), the Interesting Item (d100, rolling the table it names), the Tasmere 2d6 difficulty and, when Who is a Pokemon, which one (a d6 row of the Common, Uncommon or Rare column; blank rows reroll; an active swarm replaces the list) and its sheet (Rules/04 rolls plus egg moves). **Wild Pokemon only** uses the rarity d6 instead of Who. Every step can be rerolled, and every roll goes to the roll log. A roll on a hidden place says only "a hidden place" there.
- **What difficulty sets:** Rank (one Pokemon, Ranks moved from the party's average) or Number (more Pokemon at the average). Species whose dex text mentions packs, herds, swarms and the like default to Number; otherwise a d2 decides. ⚠️ The steps and counts are a first draft: the owner changes them in **Settings**.
- **Only the GM rolls.** Players see the Open and Loot tabs. The roll uses the place's own list (or its biome's): that's the only weighting.
- **Hidden wild lists:** every wild list is owner-only (`gm_lists`). The biome or place keeps a players' copy: a Pokemon the GM has revealed shows its name, and the rest show as "?". On the Region screen, the owner taps 🔒/👁 beside a Pokemon to show or hide it, or uses **Show all to players** and **Hide all**. A new Pokemon in a slot starts hidden. Lists from before 29 Dec 2026 move into `gm_lists`, all hidden, the first time the owner opens the campaign.
- **Save encounter** shares it in the **Open** tab and marks its Pokemon seen for the party trainers you can edit. There, track each wild Pokemon's Health, status and Boss, mark it Defeated or Fled, or **Throw a ball**.
- **Throwing:** the thrower's ball die + Trainer Level against the Catch Die + Rank + modifiers (Health, status, Boss, more conscious enemies), with the chance shown first. Above 75% Health it can't be caught. A specialist ball's condition, the Heavy Ball's weight step and the Timer Ball's rounds are picked in the dialog. A ball from the bag is taken out with a ledger entry. On a catch, the Pokemon joins the trainer's team (or box) with 2 Friendship (0 for an aggressive catch, plus the Friend or Luxury Ball's bonus), and is marked caught.
- **Loot:** item drops from any Sage table into a Bag, and the Social Media Sticker (it shows on the winner's Team screen, Progress tab). Prize money isn't rolled: the Battle screen shows it when a trainer battle ends, 250 × the loser's best Rank, from what they have over P1000 (Rules/07).

## NPCs and rumors

On the **Story** screen: the **People** tab and the **Rumors** tab (`#rumors`).

- **NPCs** have a role (gym leader, townsperson, villain team, rival, League or Ranger, professor, trainer), town, where they're found, Pokemon, quirk, side quest and notes. The owner also sees a **GM only** block: what they're based on, hooks and GM notes (stored owner-only in `gm_notes`). Filter the list by town, role or faction. An NPC the party hasn't met stays hidden until the owner reveals them.
- **Random NPC** (`#npcgen`): a d20 on each column (first name, surname, role, personality, wants to…, quirk) and a d10 attitude on the Reaction scale, applied to every trainer when you keep them. A role marked (T) also rolls a team: Easy 1 Pokemon, Average 2, Hard 3, Very Hard 4, on the Tasmere 2d6, at the Rank that difficulty sets from the party's average. ⚠️ Species come from the dex's Common, Uncommon and Rare Pokemon (the rarity d6, then which one), not evolved to fit the Rank. Every part can be rerolled. A player's rolls go to the roll log; the owner's stay out of it unless they untick **Secret**. The owner edits the tables under **Tables…**.
- **Rumors:** players see a rumor once it's heard, and its truth only once the owner reveals it. A rumor not yet heard is owner-only (`gm_rumors`), and every truth is in `gm_notes`. Anyone can add a rumor they heard. **Follow it** opens a rumor thread.
- **The party asks around** (owner): pick the town, then **Draw a rumor**. It takes an unheard rumor from that town, then from the regional list (no town), and only then rolls a random one. **Random rumor** rolls one straight away: Source, Subject, Detail (d20s), then Where and Truth (d6s). A subject about the swarm, a Pokemon hidden on a nearby route, an NPC from the list, a gym leader or a rival fills in from the campaign (rerolled if there's nothing to fill it with). Nearby comes from the place's nearby lists and its routes; "somewhere the party hasn't heard of yet" picks a hidden place. These rolls never go to the shared roll log. Edit the text, then **They hear it** or **Keep for later**.
- **Town gossip** (owner): everyday talk, from tables built into the app (`GOSSIP` in `js/people.js`), so it works in any campaign. A d10 for who says it (1–6 a local, with a name and role from the NPC tables; 7–10 around town: the Pokemon Center, the mart's notice board, the café, the radio), a d20 subject, a d6 for what's said about that subject, and the d6 truth. The local isn't added to the NPC list: their name is kept on the rumor as who it came from.
- The oracle's "a new NPC appears" links to Random NPC, and "a rumor surfaces" to the Rumors tab.

**Firestore rules:** trading needs the updated `firestore.rules`, which lets a player hand their own Pokemon to another player's trainer. Paste it into the console and publish again (step 4 above).

**Firestore rules:** whispers now have their own collection (`whispers_<player email>`), which needs the updated `firestore.rules`. Publish it (step 4 above) **before** pushing the app: until then, sending a whisper fails with a permission error.

**Firestore index exemption (optional, saves storage).** Firestore indexes every field, and each document's data sits in one big `json` field nobody searches, so that index is wasted storage. `firestore.indexes.json` switches it off for every collection. The app works the same without it: Firestore only indexes the first 1,500 bytes of a long text field, so the saving is small, and a campaign stays well inside the free 1 GiB. Skip it unless storage use gets close to that.

To publish it, you need the Firebase CLI. Either:

- **Without Node.js:** download the standalone Windows version of the Firebase CLI (one `firebase.exe`; search "Firebase CLI standalone binary" on firebase.google.com). Run `firebase login` once, then, from the `app` folder:

  ```
  firebase deploy --only firestore:indexes --project pokemon-companion-381bf
  ```

- **With Node.js:** from the `app` folder, run `npx firebase-tools login` once, then:

  ```
  npx firebase-tools deploy --only firestore:indexes --project pokemon-companion-381bf
  ```

  Write `firebase-tools`, not `firebase`: with `npx`, `firebase` is the JavaScript library, which has no command and fails with "could not determine executable to run".

To check it went through, open **Firestore → Indexes → Single field** in the console: the exemptions list shows each collection with the field `json`. Run the deploy again whenever a new collection is added to the file.

If it asks whether to delete indexes that aren't in the file, answer **No**. Each player's `private_<email>` and `whispers_<email>` collections have names the file can't list; to cover them too, add the same exemption in the console (**Firestore → Indexes → Single field → Add exemption**: collection ID `whispers_<their email>`, field `json`, every index off). This is optional: those collections are small.

## Breeding, Eggs and buying Pokemon

The **Breeding** screen (`#breeding`), from the **Eggs** card on a trainer's Pokemon tab.

- **Breeding Pairs** (Rules/04): a female on the team (not the box) with at least 6 Friendship, and a male with more than 6 who shares an egg group with her. Each mother takes her eligible mate with the highest Friendship, and a male is in one pair only. Females who can't breed are listed with the reason.
- **The weekly check** shows as due once a week (Monday to Sunday). **Roll this week's check** rolls 1d20 for each pair: a 20 lays an Egg. The day end reminds you on Mondays.
- **Downtime Day…** on a pair spends the trainer's day (or night) taking her and a partner somewhere to relax. It shows on the Calendar, where it can be taken back. Their next check is DC 15, and an Egg from it is from that partner.
- **Eggs** hold the mother's earliest stage and hatch after its Egg Cycle. ⚠️ The standard Pokedex doesn't name evolutions, so there the Egg holds the mother's own species with a "check species" badge: edit it. **Hatch** rolls the Pokemon at Rank 1, with 2 Friendship (⚠️ Rules/04 gives none), and 1d6 + 1 days until it can battle and train (a badge on its sheet).
- **Buy and sell** at the Rules/04 prices. Anything not paid for is rolled. Special Pokemon have no price; Pseudo and Fossil aren't in the tables either, so type an agreed base. Money goes through the Bag. A sold Pokemon's sheet is removed (the History screen can bring it back).

## Alerts

The app tells each person when something needs them:

- **Chat:** a message from someone else has been unread for 2 hours (whispers count).
- **Trades:** a trade has been offered to one of their trainers. A trade to a trainer with no player goes to the GM. Trades with an NPC never alert anyone.
- **Battles:** it's their turn in a battle and nothing has happened in it for 2 hours. Wild Pokemon's and foes' turns are the GM's.

There are three ways to hear about it:

1. **In the app.** A strip above the screen lists them. Click one to go to it, or × to dismiss it on this device (it comes back if something new happens).
2. **Notifications on this device** while the app is open, even in a background tab: **Campaigns → ⚙ Settings → Alerts → Notifications on this device**. The browser asks for permission. On an iPhone this needs the app added to the Home Screen.
3. **Discord pings** when the app is closed (below). On unless the player unticks **Discord pings** in the same tab.

Every member has the ⚙ Settings button: players see only the Alerts tab, and the GM sees it beside the campaign's own settings.

**One of each kind at a time.** After one notification (on a device) or one ping (on Discord) about the chat, a trade or a battle, nothing more of that kind is sent until the person is back in the app, on any of their devices. So a player away for 12 hours gets at most three: one for the chat, one for trades, one for battles. Anything that comes up meanwhile waits in the strip and counts as sent, so there's no burst when they return. Things due in the same check come as one notification or one Discord message.

Battles keep `meta/turns` up to date (whose turn it is, and when the battle last changed), so the alerts never need to read every battle. Each person's read position, when they were last in the app (saved at most every 10 minutes while it's in front) and Discord setting are kept in their private collection (`private_<email>/alerts`), which only they and the GM can read.

### Discord alerts

A GitHub Actions job (`.github/workflows/discord-alerts.yml`) runs `tools/discord_alerts.py` every 30 minutes. It reads each listed campaign, works out the same alerts, and posts one message per campaign that @mentions each player it's for. It posts each alert only once, and after pinging a player about one kind of alert it holds the rest of that kind until they've been back in the app (see "One of each kind at a time" above). It records what it has sent in the `alertState` collection, which the app's users can't read or write. It uses up to about 70 reads a run for a campaign of five (the newest 30 chat messages are most of it), so about 3,400 of the 50,000 free reads a day. In the app, alerts cost only a few reads: one per open copy of the app each time a battle's turn record changes (at most every 2 minutes per battle, or when the turn moves), and one for the GM's open app when a player's alerts record is saved.

Setting it up (once):

1. **A Discord webhook** for the channel the pings should go to: Discord → the channel's settings → **Integrations** → **Webhooks** → **New Webhook** → **Copy Webhook URL**. This can be the same webhook as the day-end posts, or a different channel.
2. **Each player's Discord user id:** in Discord, **User Settings → Advanced → Developer Mode** on, then right-click the player → **Copy User ID**. A player with no id listed isn't pinged.
3. **The campaign id:** the part after `#join/` in the campaign's invite link, before the next `/`.
4. **A Firebase service account key:** Firebase console → gear → **Project settings** → **Service accounts** → **Generate new private key**. This downloads a JSON file. It can read and change everything in the project, so keep it only in the GitHub secret below, and delete the downloaded file afterwards.
5. **Two repository secrets** on GitHub (the app's repository → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**):
   - `FIREBASE_SERVICE_ACCOUNT`: paste the whole JSON file.
   - `ALERTS_CONFIG`: which campaigns to check, in this form (one entry per campaign):
     ```json
     {
       "app": "https://nicole-aylin.github.io/Pokemon-Companion/",
       "campaigns": {
         "CAMPAIGN_ID": {
           "webhook": "https://discord.com/api/webhooks/…",
           "players": { "player@gmail.com": "123456789012345678", "gm@gmail.com": "234567890123456789" }
         }
       }
     }
     ```
6. **Push** the workflow file, then in the repository's **Actions** tab pick **Discord alerts** → **Run workflow** to try it straight away. The run's log lists how many alerts each campaign had.

To test without posting, run `python tools/discord_alerts.py --dry-run` with the two settings in the environment (it needs `pip install google-cloud-firestore`).

Things to know:

- GitHub can start a scheduled run several minutes late, so a ping can come up to about 45 minutes after the 2 hours.
- The run log says how many alerts were pinged and how many were held for each campaign.
- GitHub turns off scheduled jobs in a repository with no commits for 60 days. Turn it back on under **Actions → Discord alerts**.
- Without the two secrets the job does nothing and succeeds, so it's safe to push before setting it up.
- The pings never include chat or whisper text: only how many messages are unread and who wrote the first.

## Chat extras: reactions, read markers, the pinned scene and handouts

- **Reactions:** hover a shared message (or tap the faint ☺+ on a phone) to add 👍 ❤️ 😂 😮 😢 or 🔥. Tap a reaction again to take it back. Whispers can't be reacted to, since every member can see reactions. They're kept in `reactions`, and the owner's tidy-up removes them with their messages.
- **Read markers:** small faces under the newest shared message each other player has read, while the chat was open and on screen. Each person's marker is `seen/<their email>`, saved a few seconds after they read. Untick **Show the others how far I've read** under the message box to stop sharing yours: it's deleted, and nothing more is saved from that device.
- **The pinned scene:** **📌 Set the scene** at the top of the chat. Where, weather and time, who's there, and what's happening (Markdown), dated today in the game. Anyone can change or clear it, and it's saved as `meta/scene`, so the History screen can undo a change. Fold it away with its title bar; it opens again when the scene changes.
- **Handouts:** the 🖼 button in the message box sends a picture (a letter, a map, a poster) as a message, to everyone or as a whisper, as the message box is set. It's shrunk to 1600 pixels across and saved as a WebP of at most 1 MB, in the sprite bucket at `handouts/<campaign>/<all or the player's email>/<id>.webp`. The **Handouts** filter lists them all by in-game day, and keeps them after the chat's old messages are tidied away. Only the campaign owner can remove one. In this-browser-only mode the picture is kept in the record, at most 1024 pixels and 300 KB.

**Rules:** these need the updated `firestore.rules` and `storage.rules`. Publish both (step 4 above, and **Storage → Rules**) **before** pushing the app: until then, reacting, read markers and handouts fail with a permission error. If you use the index exemption, deploy `firestore.indexes.json` again too, for the three new collections.

## Daily recap

**Daily recap** beside a day's Notes on the Calendar builds a summary of the day: weather, events, days spent, encounters, battles, contests, Eggs, bag changes, note titles and rolls. Edit it, then save it as that day's note (tagged "recap"). It's a shared note, so private notes, GM-only records and hidden encounters are left out.

## Offline use

- The app keeps a copy of its own files and the Firebase scripts (`sw.js`), so after one visit online it opens with no connection. Open it once online on each device you'll take offline, and once again after an update.
- Shared campaigns are kept in the browser by Firestore. Changes made offline are saved on the device and sent when the connection returns. The header shows **Offline · N changes to send**. If the server refuses a change when it arrives (say, a sheet you can't edit), the app says so and Firestore takes it back.
- Signing in needs a connection, so sign in before going offline. Signing out offline isn't a good idea: you can't sign back in until you're online.
- In this-browser-only mode everything is on the device already.

**Firestore rules:** breeding needs the updated `firestore.rules`, which treats `eggs` and `breeding` like the sheets (only the trainer's player and the owner can change them). Paste it into the console and publish again (step 4 above).
