# Hot Wheels Wishlist

A small wishlist for the Hot Wheels cars I'm hunting, with a checkbox per car. Works on phone and desktop.

- **Live:** https://mptrs.github.io/hot-wheels-wishlist/
- **Data:** `data/catalog-2026.json` is built from the [Hot Wheels Wiki 2026 list](https://hotwheels.fandom.com/wiki/List_of_2026_Hot_Wheels) (CC BY-SA). Photos load from the wiki.
- **Logo:** `img/hot-wheels-logo.svg` from [Wikipedia](https://en.wikipedia.org/wiki/File:Hot_Wheels_logo-en.svg).
  `img/th.svg`, `img/sth.svg` and `icon.svg` use its flame. Hot Wheels is a trademark of Mattel; this is a personal fan list.
- **My list:** `data/collection.json`, the 2026 cars I'm still looking for. Per car: `wish` (`true` = on
  my wishlist, `false` = bonus TH/STH, only listed in case I come across one). Without `wish`, TH/STH
  count as bonus and other cars as wishlist. **Got it!** moves a car off this list into
  `data/owned.json`, with `list: "wish"` or `"bonus"` so the progress bar still counts it.
  A toast offers Undo.

## Shop mode

Tap **Shop** for a shelf view to hold next to the pegs: big photos of what I'm still looking for,
with tabs for the wishlist, the Super Treasure Hunts and the Treasure Hunts (each with a tip on how to spot one), and a grid button for more cars at once.
"Check one number" looks up a single card. The screen stays on, and `sw.js` caches the app and the
photos so it also works without signal.

## Collection

The **Collection** tab holds everything I own (`data/owned.json`), sorted by year. Add a car by year and number (or name); cars older than the
catalogs in `data/` (2020–2027) can be added by hand with name, year and series. Each year shows
the cars by series or by number, and search looks through all years at once.

## Editing

Anyone can view. To edit, tap the lock icon and paste a GitHub fine-grained token with
**Contents: Read and write** on this repo only. The token stays in that browser. Every change is saved
as a commit to `data/collection.json` or `data/owned.json`, so all devices stay in sync. Without signal,
changes wait on the device and are saved once GitHub can be reached.

## Updating the catalog

Runs every Monday for 2025–2027, or by hand: **Actions › Update catalog › Run workflow**. Locally:

```
node scripts/update-catalog.mjs 2027 2026
```

Cars without a toy number yet are skipped, and a list that suddenly looks broken is not saved.
