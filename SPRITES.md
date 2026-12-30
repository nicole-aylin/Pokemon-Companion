# Updating the sprites

A quick reference for adding or changing sprites once the private bucket is set up. The one-time setup is in [SETUP.md](SETUP.md) under "Where the sprites live (private)".

Run every command from the **PokemonTTRPG** folder.

## How it fits together

| Piece | Where | Published? |
|---|---|---|
| Full-size art | `Art/Pokemon/` | Never: it's outside the app |
| Sprites (256px WebP) | `app/assets/sprites/` | No: `.gitignore` keeps them out of git |
| The same sprites, for players | Bucket `pokemon-companion-381bf.firebasestorage.app`, folder `sprites/` | No: signed-in accounts only |
| List of which species have a sprite | `app/js/sprite-index.js` | Yes: it holds codes, not names or images |

Players' browsers keep each sprite once downloaded. They fetch it again only when its fingerprint in `sprite-index.js` changes, so a sprite changes for players only once the new `sprite-index.js` is pushed.

## Adding or changing art

1. **Add the image** to `Art/Pokemon/`, named after the species, such as `Albuff.png`. Case, spaces and punctuation don't matter, so `Avalugg_Regional.png` matches "Avalugg (Regional)".
   - For different male and female looks, use `<name>_male.png` and `<name>_female.png`.
   - Any species in `Rules/Data/TM-Dex.md` or `Rules/Data/Pokedex.md` can have a sprite: custom, canon or a regional form. A regional form needs its own image (`Gyarados_Regional.png`): it never uses the canon one.
2. **Build the sprites:**
   ```powershell
   python app/tools/build_sprites.py
   ```
   It only remakes sprites whose art is new or changed, so it usually takes seconds. It keeps track in `Art/.sprite-build.json` (outside the app, never uploaded). To remake every sprite, for example after changing how sprites are made in the script, add `--all` (this takes about ten minutes):
   ```powershell
   python app/tools/build_sprites.py --all
   ```
   This needs Pillow. If it says Pillow isn't installed, install it and run the build again:
   ```powershell
   pip install pillow
   ```
3. **Check them on this PC (optional):**
   ```powershell
   python app/tools/serve.py
   ```
   Then open http://localhost:8765/?local. In `?local` mode the app reads `app/assets/sprites/` directly.
4. **Upload them to the bucket:**
   ```powershell
   python app/tools/upload_sprites.py
   ```
   This makes the bucket match `app/assets/sprites/` exactly: new and changed sprites go up, and removed ones are deleted. It also re-applies `app/cors.json`. It's safe to run as often as you like.
5. **Commit and push `app/js/sprite-index.js`.** Players see the change the next time they open the app.

**Always upload before you push.** If `sprite-index.js` goes live first, players briefly see initials for the new sprites. The app doesn't save that miss, so the sprites show once they're uploaded and the page is reloaded.

## Removing a sprite

Delete or rename the image in `Art/Pokemon/`, then follow steps 2, 4 and 5 above. The build deletes the unneeded sprite, and the upload deletes it from the bucket.

To take **every** sprite down, make `app/js/sprite-index.js` an empty list (`export const SPRITES = {};`), then commit and push it.

## The app at a new address

If the app moves, or you test on another port, add the address to `app/cors.json`. Give the domain and port only, with no path, such as `https://nicole-aylin.github.io`. Then run `upload_sprites.py` again.

## On a different computer

The upload needs the Google Cloud CLI, signed in as the account that owns the Firebase project:

1. Install it from https://cloud.google.com/sdk/docs/install.
2. Sign in:
   ```powershell
   gcloud auth login
   ```

The art in `Art/Pokemon/` and the built sprites aren't in git, so copy them over as well, or rebuild the sprites from the art.

## Never

- **Never commit `app/assets/sprites/`.** That would publish the images on GitHub Pages for anyone to see.
- **Never change the code to use `getDownloadURL`.** Its links work for anyone, signed in or not. The app uses `getBlob`, which checks sign-in every time.

## If a sprite shows only its initial

On the published app, press F12 and look at the browser's console:

| Message | Meaning | Fix |
|---|---|---|
| `storage/unauthorized` | The Storage rules aren't published, or the player isn't signed in with a verified Google account | Paste `app/storage.rules` into **Storage → Rules** and click **Publish** |
| `storage/object-not-found` | The sprite isn't in the bucket | Run `upload_sprites.py` |
| A CORS error | The bucket doesn't allow this address | Add the address to `app/cors.json`, then run `upload_sprites.py` |
| Nothing | The species has no sprite in `sprite-index.js` | Check the art's file name, then rebuild and upload |

## Who can see the sprites

Anyone who signs in with a verified Google account can read them, not only your players. They also need the app's code, which shows the bucket's name. To limit the sprites to members of your campaigns, change `app/storage.rules` so it checks campaign membership in Firestore.
