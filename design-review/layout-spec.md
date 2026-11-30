# FormulaWatch layout review

The static frames show lap 25 of the 2023 Singapore Grand Prix at 00:47:00. Timing, weather, race control, stints and the map use archived OpenF1 data. The lap total comes from the race result. The map traces Sainz’s completed lap 24 and plots car positions at the replay timestamp.

## 1440 px

- Use 32 px side gutters and a 16 px gap between the timing tower and the map column. Align both headings and panel tops with the session header’s content edges.
- Use a 1.33:1 grid. The reference frame gives the tower about 768 px and the map column about 576 px. The map drawing area is 374 px high.
- Use a 36 px event title, 18 px panel headings, 16 px driver codes and 12 px timing cells. Reserve 23 px figures for lap count and fastest lap. Keep numbers right-aligned.
- Put race control beneath the tower and put fastest lap and best sectors beneath the map. Keep the replay transport in a 67 px bottom rail.

## 390 px

- Use 12 px side gutters and full-width panels. Keep the session summary, lap, status and three tabs sticky during scrolling. Use a 27 px event title, 18 px panel headings and 12 px timing cells.
- Open on Timing with position, driver, gap, tyre and last lap. Tap a driver to reveal interval, pit count, best lap and all three sectors. Selection carries to the Map tab.
- Give Map a standalone 310 px drawing area. Keep the timing cards below it and use Strategy for the stint timeline. Pin the 62 px replay rail to the bottom with 44 px targets and a 16 px speed control.

## Contrast measured in Chrome

Ratios use the rendered foreground and background colors. Timing entries list the panel ratio first and the raised-row ratio second.

| Text | Dark | Light |
| --- | ---: | ---: |
| Body on panel | 15.55:1 | 18.44:1 |
| Muted on raised | 5.14:1 | 5.14:1 |
| Fastest overall | 6.27 / 5.76:1 | 7.84 / 7.18:1 |
| Personal best | 7.32 / 6.73:1 | 5.85 / 5.36:1 |
| Other completed timing | 12.19 / 11.20:1 | 6.28 / 5.76:1 |

Light muted text on the page is 4.83:1. White on brand red is 4.97:1. Green and yellow flag labels measure 5.07:1 and 12.65:1. The kit preserves the supplied swatches and shows the adjusted text colors used where needed. The screenshots use local font fallbacks. The stylesheet specifies Titillium Web and JetBrains Mono.

## Final implementation checks

- [1440 px dark](final-1440-dark.png) and [1440 px light](final-1440-light.png)
- [390 px dark](final-390-dark.png), [390 px light](final-390-light.png), and [390 px map](final-map-390-dark.png)

The final file uses a completed lap from the loaded session to draw the track. The replay tests used captured OpenF1 data from the 2023 Singapore Grand Prix. In Chrome, Timing, Map and Strategy fit at 360 px in both themes. Space toggled playback, the share link restored the selected car and replay position, and the play button restarted an ended replay.

Browser checks covered nothing loaded, loading, no laps, unavailable replay positions, the live token prompt, 401, 403, the live location message, connection failure, 429 with automatic retry, and replay end. Live and error cases used controlled responses. A paid live session was unavailable for integration testing. The standalone file opened directly in Chrome, and the local server served it at the root.

Final rendered contrast matched the table above. The disabled Load session label measured 5.14:1 in both themes. The enabled label measured 4.97:1. The screenshots use fallback fonts because the named fonts were unavailable locally.
