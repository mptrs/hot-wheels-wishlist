# Hot Wheels Wishlist

A small wishlist for the Hot Wheels cars I'm hunting, with a checkbox per car. Works on phone and desktop.

- **Live:** https://mptrs.github.io/hot-wheels-wishlist/
- **Data:** `data/catalog-2026.json` is built from the [Hot Wheels Wiki 2026 list](https://hotwheels.fandom.com/wiki/List_of_2026_Hot_Wheels) (CC BY-SA). Photos load from the wiki.
- **My list:** `data/collection.json` (which cars are on the list and which I've found).

## Editing

Anyone can view. To edit, tap the lock icon and paste a GitHub fine-grained token with
**Contents: Read and write** on this repo only. The token stays in that browser. Every tick is saved
as a commit to `data/collection.json`, so all devices stay in sync.

## Updating the catalog

Runs every Monday, or by hand: **Actions › Update catalog › Run workflow**. Locally:

```
node scripts/update-catalog.mjs 2026
```
