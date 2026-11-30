# FormulaWatch

FormulaWatch displays Formula 1 timing and race control from OpenF1. Open [f1-live-tracker.html](f1-live-tracker.html) directly, or run `npm start` and open http://localhost:5050 for the [landing page](landing.html) and http://localhost:5050/f1-live-tracker.html for the tracker. The tracker is a single HTML file with embedded CSS and JavaScript.

## Sessions

Choose Replay or Live, then select a season, Grand Prix and session. Replays are free. Live timing requires a paid OpenF1 access token, which stays in memory for the current page. OpenF1 currently does not publish live car positions.

Use Space to toggle replay, the arrow keys to seek 30 seconds, or Shift plus an arrow key to seek 5 seconds. The address bar tracks the session, replay position and selected driver so you can copy the current view.

The [design review](design-review/layout-spec.md) includes the layout spec, contrast measurements and screenshots.
