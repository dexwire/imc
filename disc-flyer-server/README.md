# Disc Flyer server (SpacetimeDB module)

This is the database side of the game: players, shared drills, trade post inventories, fleets and invites.

1. Install the CLI and log in:
   curl -sSf https://install.spacetimedb.com | sh
   spacetime login
2. Easiest way to get a correct project layout: run `spacetime init --lang typescript disc-flyer`, then replace
   the generated module's `src/index.ts` with the `src/index.ts` from this folder.
   (Or run `npm install` here and publish this folder directly.)
3. Publish it (pick a name nobody else has):
   spacetime publish my-disc-flyer
4. In luna_safe_online.html set STDB_DB_DEFAULT to that name (near the top of the online section), or open the page
   with ?db=my-disc-flyer on the end of the address. Commit the html to your GitHub Pages repo.

Testing locally: `spacetime start`, publish to it, then open the page with
?host=http://127.0.0.1:3000&db=my-disc-flyer

Updating later: edit src/index.ts and publish again with the same name. Adding columns needs care, see the SpacetimeDB migration docs.
