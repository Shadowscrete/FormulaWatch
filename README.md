# FormulaWatch

**Live site:** https://shadowscrete.github.io/FormulaWatch/

FormulaWatch displays Formula 1 timing and race control from OpenF1. The site is static: [index.html](index.html) is the landing page and [f1-live-tracker.html](f1-live-tracker.html) is the tracker, a single HTML file with embedded CSS and JavaScript. Deploy the folder to any static host, or run `npm start` and open http://localhost:5050 to try it locally.

## Sessions

Choose Replay or Live, then select a season, Grand Prix and session. Replays are free. Live timing requires a paid OpenF1 access token, which stays in memory for the current page. OpenF1 currently does not publish live car positions.

Use Space to toggle replay, the arrow keys to seek 30 seconds, or Shift plus an arrow key to seek 5 seconds. The address bar tracks the session, replay position and selected driver so you can copy the current view.

## Deploying

The site is plain static files with no build step. On GitHub Pages, open the repository's Settings, then Pages, and deploy from the `main` branch root. If you use your own domain, replace `https://shadowscrete.github.io/FormulaWatch/` in the link-preview tags at the top of `index.html` and `f1-live-tracker.html`, and in the live site link above.
