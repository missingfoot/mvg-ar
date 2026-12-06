# FINDINGS: Munich U-Bahn x-ray AR feasibility

Running notes, updated after each step. Newest facts win; dates are when they were checked.

## Status: paused (2026-12-06)

Development is paused: the user has left Munich. Everything up to the sign detector is built and
pushed; the next step was wiring the detector into the camera view (see "Seeing U signs in the
camera"). Write-up: jamessparkes.com, side projects, "U-Bahn X-ray".

## Design principle: built for a visitor, not a local (2026-12-06)
The user is a **traveller who doesn't know the Munich U-Bahn**. Nothing on screen may depend on
local knowledge, such as:
- what the line colours mean;
- which end station is "my direction";
- that lines share tracks;
- how tickets work;
- jargon like "timetable vs live".

When in doubt, say it in plain words or show it, the way the line badges replaced the colour-only
caps.

### Glance, don't tap (2026-12-06)
Anything you can learn by looking through the camera beats a panel you have to open: the more you
have to tap, the less point the app has over a map app. So new features show up **in the view**
(boards, poles, trains), not behind buttons. Accepted exceptions:
- one-off setup, such as typing a destination;
- the Tickets panel, which is plain UI by choice.

## Visitor roadmap (agreed 2026-12-06)
Ranked by size. Groundwork that later items reuse is built first, so nothing hard comes before
its foundations.

| # | Item | Size | Needs | Lays groundwork for | Status |
|---|---|---|---|---|---|
| 1 | Plain language: "5 min" not "5:06", "scheduled" not "timetable"/"simulated", friendlier banner, developer tools behind "Advanced" | XS | – | – | ✅ done |
| 2 | Boards: where the train goes from here (scrolling "Calling at …" list led by "Via Marienplatz" / "Away from centre") | S | – | **route-ahead helper** (`src/core/route.ts`) | ✅ done |
| 3 | Shared-platform warning (U1/U2, U3/U6, U4/U5) | S | route-ahead | – | ✅ done |
| 4 | Short-trip warning ("ends here, not at Garching…"), from timetable patterns | S | route-ahead | – | ✅ done |
| 5 | Tickets: help panel (plain UI, not AR) pointing to the MVGO app, plus a one-time nudge at your first station | S | – | "seen it" tips | ✅ done |
| 6 | Entrance icons on the poles: escalator (with direction) and step-free; tap-to-inspect dropped for now | S | – | escalator data | ✅ done |
| 7a | Choose a destination → highlight trains that go there directly (boards and the trains themselves) | M | route-ahead | destination state | ✅ done |
| 7b | Journeys with changes (e.g. U3 then U2) | L | 7a | timetable journey planner (`src/core/journey.ts`) | ✅ done |
| 7c | On the train: "get off in 3 stops" (timetable-based; the inside-the-tunnel view is still backlog) | L | 7b, ride-mode backlog | `src/core/ride.ts` | ✅ done |
| 7d | Best exit at the destination (addresses): which exit, which end of the train, a green pin | M | 6, 7a | `src/core/exits.ts` | ✅ done |
| 8 | Recent destinations: one tap to pick again, ✕ to remove (added 2026-12-06) | S | 7a | saved places | ✅ done |
| 9 | Search any address → the nearby station with the fewest changes (OSM geocoding) | M | 7b | – | ✅ done |
| 10 | Personal pins (e.g. your hotel), like the city-centre pin | S | 8 | `src/core/pins.ts` | ✅ done |
| 11 | Tap a station or train in the camera (or on the map) for a short card about it | M | – | `src/core/identify.ts` | ✅ done |

**Next, in order (2026-12-06): quick wins first, then groundwork, then the big ones it leads to.**

| # | What | Size | Needs | Status |
|---|---|---|---|---|
| Q1 | "Leave in 5 min" in the journey summary when you walk to the first station | XS | 7b | ✅ done |
| Q2 | Arrived: say so when you reach the destination, one tap to clear it | XS | 7b | ✅ done |
| Q3 | Step-free switch (Settings): the best exit uses a lift or step-free entrance | S | 7d | ✅ done |
| Q4 | Depth cues outdoors: a shaft from each underground station up to street level (backlog 4) | S | – | ✅ done |
| G1 | Track path between stations (`pathAlong`); your route drawn along the tunnels, map and camera | M | 7b | ✅ done |
| G2 | Track direction at your train's position, for a heading that ignores the compass | S | G1, 7c | ✅ done |
| B1 | In-train heading: track direction + gyro instead of the compass while riding (backlog 2) | M | G2 | 🟡 first step: Line up on the train |
| B2 | Ride view: the tunnel from inside as a tinted tube you travel through (backlog 1) | L | B1 | – |
| B3 | Walking directions to and from stations (street routing) | L | – | – |
| B4 | Following your train above ground too (GPS + timetable) | M | 7c | – |
| S1 | Station view: a flat timetable once you're down in a station (your idea, 2026-12-06) | M | 7b, 7c | ✅ done |
| S2 | Seeing the station: camera recognition of platforms and signs for a true in-station overlay | XL | – | research only; U-sign detector done (below) |

Rules used by items 2–4 (all from the GTFS timetable patterns, nothing hand-listed except the
centre stations):
- **Short trip:** another pattern of the same line and direction continues past this trip's last
  stop. Its furthest terminus is "the end of the line".
  - On the board this showed as "Ends here, not at Garching-Forschungszentrum", which read as
    cryptic on the phone (2026-12-06). It's now "Short trip: doesn't go on to
    Garching-Forschungszentrum". It's hidden when the train still reaches your destination, since
    then it's just noise.
- **Shared platform:** two lines whose next stop from this station is the same station.
- **Centre stations** (assumption, picked by hand): Marienplatz, Hauptbahnhof, Odeonsplatz,
  Karlsplatz (Stachus), Sendlinger Tor. No hint is shown when the next stop is itself central.

### Departure boards are HTML now (2026-12-06)
The boards used to be canvas pictures on sprites in the 3D scene. That's cheap for text that
changes once a second, but a scrolling line would mean re-sending the whole image to the GPU every
frame, and the text was blurry up close. Boards are now HTML elements over the camera view
(`src/ar/boards.ts`):
- **Floating boards** hang over stations you look towards. Each frame their station anchor is
  projected through the camera, and the board is kept fully on screen, below the top badges.
  Up to 2 show at once. (2026-12-06, your feedback) Boards are no longer held on screen: they
  move with their station and slide off the sides like a real sign. They're picked from stations
  within the visible width plus half a board plus 6°, so a board is placed just off screen before
  it slides in. Before, a board was clamped to the screen edge and then popped out. Boards are still
  kept below the top badges.
- **Stacked boards** (2026-12-06, your idea): boards may overlap now; the old "at least 15° apart"
  rule hid the second board when two stations were nearly in line. Overlapping boards stack like
  cards:
  - the nearest station is on top;
  - a board behind another is see-through (45 %) and lifted so its header peeks out above;
  - tap it to bring it to the front. It stays there until it goes out of view or you tap another. They show at most 5
  rows, then "+ N more".
- **Your own station's board** (within 60 m, or in platform mode) is docked at the bottom like a
  departure screen, up to 42 % of the screen height, and scrolls at big interchanges. Before, it
  hung in the air in front of you.
- **Rows:**
  - line badge, destination and countdown;
  - a scrolling **"Calling at …"** line (the UK station-board idea), led by "Via Marienplatz" or
    "Away from centre". It pauses 2 s on the next stop, then scrolls at 45 px/s and loops, using
    the Web Animations API on the compositor: no work per frame;
  - (2026-12-06, your feedback) the marquee is smaller (11 px) and has its own line across the
    whole row; "then N min" under the countdown was dropped to make room. A live countdown is
    still shown in green;
  - top row: smaller line badge; the end station and countdown are the same size (15 px); the "→"
    before the end station was dropped (it meant "towards" but read as a direction on screen),
    also on the 3D train labels;
  - on the iPhone the marquee still looked bigger than the row above: iOS Safari "text autosizing"
    enlarges long runs of text, and the marquee is one very long line. Turned off with
    `-webkit-text-size-adjust: 100%` (headless Chromium doesn't autosize, so screenshots here
    didn't show it);
  - on the iPhone the marquee froze after a while and then went blank. It didn't happen in
    Chromium (2 min test). Likely cause (not confirmed): Safari ran the Web Animation on the
    compositor with the whole several-thousand-pixel strip as one layer, and stopped drawing it.
    The marquee is now moved from JS each frame (a plain transform, only while the board is
    visible), so there's no animated layer. Needs re-checking on the phone;
  - a short-trip warning when it applies.
- Shared-platform warnings sit at the bottom of the board.
- Rows are updated in place, so marquees don't restart every second. Safari draws the text, so
  it's sharp and handles ß/ö/ü.
- **Groundwork:** HTML boards can be tapped, which item 6 and later "tap a station" can build on.

### Tickets panel (2026-12-06)
"Tickets" in the bottom bar opens a plain help panel, not an AR overlay. The first time you're at a
station, a one-time message points to it. It's remembered in localStorage (`mvg-ar.ticketHintSeen`).

Facts in the panel, checked 2026-12-06:

| Fact | Source |
|---|---|
| Tickets bought in MVGO (official MVG app) are valid from purchase, no stamping | [mvg.de: Handyticket](https://www.mvg.de/services/unsere-apps/mvgo/handyticket.html?lang=en) |
| Since Jan 2026: single, day and week tickets and connecting tickets without registration, paid with Apple Pay / Google Pay | [SWM press release 01/2026](https://www.swm.de/unternehmen/presse/pressemitteilungen/2026/01-2026/mvg-handytickets-mvgo-ohne-registrierung-app) |
| Strip ticket (10 strips) in MVGO, still needs an M-Login account | [mvg.de: Streifenkarte as Handyticket](https://www.mvg.de/services/unsere-apps/hilfe-mvgo/hilfe-ticket/ticketfragen-13.html), [mvg.de: Streifenkarte](https://www.mvg.de/abos-tickets/einzel-und-tageskarten/streifenkarte.html?lang=en) |
| Paper tickets: stamp at the platform entrance (U-Bahn) at the validators; tickets bought in trams/buses are already stamped | [MVV: tickets & day tickets](https://prod-www.mvv-muenchen.de/en/tickets-and-fares/tickets-daytickets/index.html) |
| No valid ticket: €60 (erhöhtes Beförderungsentgelt) | [MVV: Ticketkontrolle](https://www.mvv-muenchen.de/mvv-und-service/service/ticketkontrolle/index.html), [mvg.de: EBE](https://www.mvg.de/services/ebe.html?lang=en) |
| MVGO on the App Store | [apps.apple.com id991757585](https://apps.apple.com/de/app/mvgo/id991757585) |

**Unverified:**
- The Google Play link uses package id `de.mvg.more`, taken from an APK mirror listing, not
  from Google Play itself. Check it on an Android phone.
- "Blue machine marked E" comes from travel guides plus the MVV wording; no official photo was
  checked.

**Deliberately left out:** prices and zones. They change, and the app always shows the current
ones.

### Destination: "Where to?" (2026-12-06)
- **Search** (`src/core/destination.ts`) forgives case, accents, ß/ss and ae/oe/ue, so
  "muenchner", "munchner" and "Münchner" all match. Results rank starts-with first, then word start,
  then anywhere.
- **Landmarks** visitors know map to the nearest U-Bahn station. These pairings are hand-picked
  from general knowledge, not from a dataset; please correct any:

  | Landmark | Station |
  |---|---|
  | Allianz Arena | Fröttmaning |
  | Olympic Park, BMW Welt | Olympiazentrum |
  | Oktoberfest | Theresienwiese |
  | Hofbräuhaus, Viktualienmarkt, old town | Marienplatz |
  | English Garden | Universität |
  | Residenz | Odeonsplatz |
  | Pinakotheken | Theresienstraße |
  | Main train station | Hauptbahnhof |
  | Airport | not on the U-Bahn: the note says "S-Bahn S1 or S8" |
- **Station notes:** Olympia-Einkaufszentrum is labelled as a shopping centre, not the Olympic Park.
- **Boards:**
  - Rows whose train calls at the destination are highlighted green and sorted first, with
    "✓ To X: N stops, there in M min" (shortened, see below). The time comes from the timetable, delay-adjusted when
    live.
  - (2026-12-06, your feedback) a train that goes there drops its "Calling at" marquee and shows
    just "Olympiazentrum · 9 stops · ETA 26 min": no check mark, nothing else to read.
  - Other rows are dimmed.
  - If only the second train of a row goes there (short trips), the row says "Not this one: the
    train in N min goes to X".
  - "No direct train to X from here" when nothing goes there. Journeys with changes are item 7b.
- The destination is kept in localStorage and shown as a green chip at the top: tap it to change
  it, ✕ to clear it.

### "Your train" in 3D (2026-12-06)
With a destination set, trains that still stop there get a pulsing green glow and a green-framed
label ("U3 → Moosach ✓ your train"), so you can watch yours come through the tunnel without
reading a board.
- **Rule:** the train's trip pattern contains the destination at or after the train's next stop
  (`trainCallsAt` in `src/core/trains.ts`, `Engine.trainGoesTo`). Short trips that end before it
  don't light up.
- They are drawn and labelled out to **1500 m** (other trains: 500 m), so yours shows up early.
- **Missed** (2026-12-06, your feedback: your train passed your station and kept going, still
  green). The rule is now tied to a **boarding station**: the station you're at, else the nearest
  one.
  - "Your train" = calls at the boarding station, then later at the destination, and hasn't left
    the boarding station yet (delay-adjusted departure, plus the timing lead).
  - Once it has left: red glow and a red "missed" label for 60 s, fading over the last 20 s,
    then an ordinary train. The next train still on its way to you is the green one.
  - The label tag is now "your train" (no check mark), matching the board rows.
  - Pure rule `journeyMark` in `src/core/trains.ts`, with tests.
- Checked headless: at Sendlinger Tor with Olympiazentrum as the destination, the U3 trains to
  Moosach light up; the label is readable at 1.4 km.
- **Not yet:** the train's body at 1.4 km is only a few pixels; the label carries it. Untested on
  the phone.

### Train timing lead (2026-12-06)
On the platform at Alte Heide the real train was a little **ahead** of the 3D one.
- **What the live feed gives (checked 2026-12-06):** MVG `realtimeDepartureTime` and
  `plannedDepartureTime` are whole minutes (every value ends in `:00`), and `delayInMinutes` is
  whole minutes. So a "+1 min" train may be a few seconds or a minute and a half late: the model
  can be off by up to about a minute either way. The timetable (GTFS) itself has 10 s steps and
  20 s dwells, so it is finer than the live data.
- **Network latency is not the issue:** a delay value stays valid for minutes, so a few seconds
  of polling delay doesn't move the train.
- **Fix:** the model runs `lead` seconds ahead of the clock, for trains and for board countdowns
  and ETAs alike. Default **+20 s, an ASSUMPTION** from one observation. Tune it under Advanced →
  Calibrate → Lead (−60…+120 s); it's saved with the other calibration values.
- **To measure:** note when the real train stops at the platform and when the 3D train does, a
  few times, and set Lead to the average gap. A per-line or "MVG rounds up/down" rule can follow if
  the gap turns out to be consistent.

### Trains jumping back and forth (2026-12-06)
Seen in testing: a train ran along, vanished and reappeared behind itself, ran on, then vanished
and reappeared further ahead.
- **Cause:** live delays come from the departure lists of polled stations, refreshed every 30 s. A
  departure leaves the list once the train has left that station, so its correction disappeared.
  The train fell back to its timetable position, about a minute's travel ahead. When the next
  station's list reported the delay again it jumped back. With whole-minute delays each jump is a
  few hundred metres.
- **Fix 1, remember delays** (`Engine.remembered`): a matched correction is kept per trip stop for
  20 min after it was last seen (or until the trip leaves the loaded window). Newer corrections at
  later stops still take over from there on.
- **Fix 2, slide corrections** (`TrainLayer.smoothed`): when a train's computed position moves
  more than it could have travelled since the last frame, the drawn train keeps its place and the
  gap decays (time constant 1.2 s, settled in about 4 s). Real motion is untouched. Changing the
  Lead slider slides too. Off in the debug map, whose time scrubber jumps on purpose.
- Checked headless: adding a minute of lead slid a U3 about 300 m smoothly over about 5 s. Fix 1 can only
  be checked with live data on the phone.

### Map view (2026-12-06)
The Departures button is gone: boards and station arrows are always on. In its place, **Map**
switches to a 3D overview (the button then reads "Camera" to go back):
- a second camera about 55° above the horizon, far enough that ±700 m fits across the portrait
  screen. Being far away, the perspective is nearly isometric;
- **heading-up** (changed 2026-12-06, your feedback: like a car sat-nav, keeping the AR
  convention). You stay at the centre with your cone pointing up the screen, and the world turns
  around you as you turn. The map heading follows the phone with a little extra smoothing. A
  compass (red needle and N) in the top right shows where north is;
- **tilt follows the phone** (2026-12-06, your feedback: like standing over a real map). The map
  camera looks down at the phone's own angle: point the phone at the ground for a top-down view,
  raise it to look across towards the horizon. Limited to 15–88°, smoothed. The camera also comes
  closer as you raise the phone (40 % of the distance at 15°), so the low view isn't a thin
  far-away strip. It opens at whatever angle the phone is held;
- **range follows the tilt** (2026-12-06): looking straight down it draws 1.5 km (all that fits the
  screen); raised to the horizon, up to 4 km. Trains, station names and tunnel fade all follow it.
  A distance haze in the background colour (`THREE.Fog`, measured from the map camera) melts the
  far edge into the horizon. Streets are built once, out to 4.3 km, when the map first needs
  them; that avoids rebuilding while you tilt. Names over 2 km away are dimmer, and names never sit
  under the top badges;
- **you**: a small blue ball with a soft glow that gently breathes (it replaced a flat dot and white
  ring on 2026-12-06, which read as a big unwieldy circle), plus a 60° view cone that turns with the
  phone. It sits at your height (on the platform when you're underground) and keeps about the same
  size on screen;
- ~~a ground grid~~ (removed 2026-12-06: the streets give place and scale), station names (destination in green), trains within
  1.5 km. Only your train and missed trains keep a label;
- tunnels fade at the map's edge instead of 250 m out, and are drawn 2.5× thicker;
- hidden in the map: the camera feed, floating boards, edge arrows and the docked board (it would
  cover half the map).
- **Streets** (2026-12-06): a faint street layer from OpenStreetMap (`scripts/streets.ts`,
  Overpass `highway` = motorway … tertiary, residential, unclassified, living_street, pedestrian;
  no service roads or footpaths), within the U-Bahn area plus 1.5 km. Ways are simplified to 2 m
  and stored as Int16 local metres: 29,339 ways, 78,728 vertices, **0.4 MB**
  (`data/build/streets.bin`). In the app only streets within 2.2 km of you are built (rebuilt
  after 600 m), each vertex on the DGM5 ground. Three shades: main roads brighter, residential
  fainter. They're drawn under everything (no depth test or depth write).
- **Not yet:** buildings, street names, and pinch to zoom.

### Dark mode and Home Screen app (2026-12-06)
- **Dark:** `color-scheme: dark` (meta and CSS), `theme-color` black, and a black page
  background behind the camera feed and the map, so Safari's top and address bars go black.
  The debug map page is dark too.
- **Add to Home Screen** (Safari → Share → Add to Home Screen) opens full screen with no Safari
  bars: `apple-mobile-web-app-capable`, a web app manifest (`display: standalone`, portrait), and
  icons in `public/` (180 px Apple touch icon, 192 and 512 px). The status bar is
  `black-translucent`: the camera runs under it, and the UI already keeps clear using the safe-area
  insets.
- **Note:** the Home Screen app has its own storage, separate from Safari. Destination,
  calibration and the depth log start empty there.

### Entrance icons: escalators and step-free (2026-12-06)
Icons on the pole are simpler than tap-to-inspect and visible at a glance, so item 6 became this:
- Under the U sign: an **escalator** icon (arrows: ↓ down into the station, ↑ up only, both, or
  none if the direction isn't mapped) and a **wheelchair** icon for step-free entrances. The text
  plate within 150 m repeats them in words.
- **Data:**
  - escalators are OSM `highway=steps` + `conveying=*` ways within 60 m of an entrance, attached
    to the entrance when one of their ends is within 15 m (separate Overpass query, cached in
    `data/raw/overpass-escalators.json`);
  - direction: `forward`/`backward` relative to the way, turned into "away from the entrance =
    down" (assumes the entrance is at street level); `reversible` = both;
  - several escalators at one entrance combine ("down" + "up" = both).
- **Result:** 842 escalators near entrances, 550 attached. Of 633 entrances: 276 both
  directions, 30 up only, 13 down only, 116 escalator with unmapped direction, 198 none.
  Step-free: 270 yes, 398 no, 15 unknown.
- **Not shown:**
  - exit-only entrances: OSM has none tagged in Munich (0 of 683);
  - escalators inside the station (mezzanine to platform): only the street-level end is matched.
- Lifts already have their own pole with the lift sign.

## Summary so far

| Area | Status | Notes |
|---|---|---|
| OSM track geometry | ✅ works | All 8 lines stitched with zero gaps from PTv2 route relations |
| OSM stations | ✅ works | 100 subway stations, all linked to stop positions via `stop_area` relations |
| GTFS timetable | ✅ works | MVV Gesamt feed; all 14,632 U-Bahn trips routed onto OSM track, 0 unmatched stops |
| Station entrances | ✅ works | 633 entrances + 50 lifts from OSM, all 100 stations covered, 678/683 linked via stop_area |
| Station depths | ⚠️ estimated | automatic: 7 from Wikidata, 87 from OSM levels (±5 m), 6 surface; hand values override (Step 10) |
| Live departures | ✅ works | MVG endpoint verified, proxy caches 30 s, ~20 % of U-Bahn departures carry realtime data |
| AR view (iPhone, portrait) | ⚠️ works outdoors, **broke underground** | First real test at Alte Heide (U6): roughly right outside; underground GPS + compass failed. Fixes in Step 8, not yet re-tested |
| API-down fallback | ✅ works | Badge switches to "simulated", trains keep running on the schedule |

---

## Step 1: Data pipeline (2026-12-05)

`npm run data` (cached) runs in about 11 s. `npm run data -- --refresh` re-downloads Overpass and GTFS.
Output: `data/build/{lines,stations,segments,schedule,report,unmatched-stops}.json`,
`data/manual/{station-depths,live-poll-stations}.json`.

### 1a. OpenStreetMap

- **Overpass availability:** `overpass-api.de` sometimes resets the connection (it did on the first try, then worked).
  `overpass.kumi.systems` and `overpass.private.coffee` answered **HTTP 200 with an HTML error page**
  ("open64: No such file … osm3s_osm_base"), and `maps.mail.ru` worked. The fetcher tries the mirrors in order and
  rejects any response that isn't JSON.
- **Route relations:** all 8 lines are PTv2 (`public_transport:version=2`), with one relation per direction plus
  short-turn variants (U3 Olympiazentrum, U4 Theresienwiese, U6 Fröttmaning). The pipeline takes the variant with
  the most stops for each line. Way members are in order and stitched with **0 gaps** on every line.
- **One centreline per line.** I use one direction's relation as the line geometry. Direction 1 runs the same polyline
  backwards. Real tracks are a few metres apart per direction; this doesn't matter at AR accuracy, but it's noted.
- **U7 geometry:** the OSM relation runs Neuperlach Zentrum ⇄ OEZ. The current GTFS U7 runs mostly
  OEZ ⇄ Sendlinger Tor/Kolumbusplatz. That's fine, because geometry and service are decoupled (see 1b).
- **Shared trunks are drawn once per line** (e.g. U1/U2/U7/U8 between Hbf and Kolumbusplatz, so tubes overlap).
  This is visual only.
- **Stations:** stop_position → `stop_area` → `railway=station` node works for every stop, so the name-based
  fallback was never needed. Hauptbahnhof has **two** OSM station nodes (U1/U2/U7/U8 level and U4/U5 level),
  which is useful because those levels have different depths. Only 4 stations carry `ref:IFOPT` in OSM; the
  rest get their MVV global ID from the GTFS match.
- **Tunnel flags:** `tunnel=yes` on almost all subway ways. Surface/bridge sections show up exactly where expected:
  the outer U6 north (Garching-Hochbrück → Studentenstadt, 36 % of U6 is not tunnel) and Neuperlach Süd (U5 end, bridge).
  U6 Garching and Garching-Forschungszentrum are tunnel stations in OSM, which is correct.
- **`layer` is not depth.** Values range from −1 to −5 and only express relative stacking at crossings. They're
  kept per vertex in `lines.json` for inspection but are not used as depth.

### 1b. GTFS

- **Source:** MVV `gesamt_gtfs.zip`, linked from the developer page as
  `/fileadmin/mediapool/developer/opendata/gesamt_gtfs.zip`. Feed version 20261102, valid 2026-11-01 → 2027-01-31,
  last-modified 2026-11-03. `stop_times.txt` is **274 MB**, so it's stream-filtered (fflate), about 6 s.
  - MVG's `google_transit.zip` (18 MB) is **fresher** (last-modified 2026-12-04) and is kept as the fallback source.
    Worth comparing if MVV's monthly cadence turns out to miss construction timetables.
- **GTFS stop IDs are MVV global IDs** (`de:09162:2` = Marienplatz, platforms `de:09162:2:51:51`). These are the same
  IDs the MVG departures API uses (`globalId`), so live matching needs no name lookup.
- **Data quirks found:**
  - Route `de:mvg:40|N40|B` (night bus N40) is tagged `route_type=1` (subway). Filtering on `route_type` alone
    would include a bus, so the filter also requires the short name to be U1–U8.
  - Route `de:mvg:302|U|U` has short name `U` with trips such as Brudermühlstraße → Goetheplatz. These look
    like depot/positioning runs. **Ignored** and logged.
  - Some U3 trips reference stop `de:09162:40:3:3` "Goetheplatz", which sits 167 m from the U-Bahn station
    (it's the bus-stop pole). Matching now accepts the platform **or its parent station** within 150 m.
  - The `stops.txt` rows for Hauptbahnhof platforms appear twice (harmless).
  - Names differ slightly: "St.-Quirin-Platz" vs OSM "Sankt-Quirin-Platz", "Garching, Forschungszentrum" vs
    "Garching-Forschungszentrum", and "Hauptbahnhof (U, Tram)". These are handled by name normalisation; no fuzzy guessing.
- **Trips run on other lines' tracks.** This was the main design change:
  - U8 trips continue past Innsbrucker Ring on **U2 track** to Messestadt Ost.
  - U7 trips run to Mangfallplatz on **U1 track**.
  - Some early-morning trips are filed under one line but use another's track.
  - Fix: every hop between consecutive stops is assigned a `track` (the line whose OSM geometry has both stations,
    preferring the trip's own line) and a direction. This is stored per pattern as `hops[]`. 866 hops use another
    line's track. Result: **14,632 / 14,632 trips routed, 0 unmatched stops, 0 dropped trips.**
- **Schedule format:** instead of only "today's trips" (which would go stale in the repo), `schedule.json` holds
  the whole feed period as 202 unique stop/time patterns, plus 14,632 trips `[pattern, startSec, serviceId, tripId]`,
  plus the service calendar. The app resolves "today" at runtime. Size is 1.1 MB raw, about 150 KB gzipped.
- **U7 inbound** (Innsbrucker Ring → Neuperlach Zentrum) has no scheduled service in this feed period. This is
  reported as information, not an error.

### 1c. Depths

- `data/manual/station-depths.json` has 100 entries, all `confidence: "placeholder"`. Values are 12 m for
  tunnel stations, and 0 m (`placeholder-surface`) for the 6 stations whose track isn't tagged tunnel in OSM.
  **None are real figures.**
- Convention: `depth_m` = metres **below** ground level. 0 = at grade, negative = elevated.
- The pipeline **never overwrites** an existing entry. It only adds new stations and warns about orphans.
- Between stations, depth is computed at runtime in `src/core` (so editing the JSON needs no rebuild; see Step 2).

### Live polling list

`data/manual/live-poll-stations.json`: 22 stations. Interchanges with 5+ lines go in first, then gaps are filled
so no line has more than 4 consecutive unpolled stations. This is generated once and is yours to edit.

### Open questions

- Real station depths: the main accuracy driver for the "x-ray" effect.
- MVV's monthly GTFS vs MVG's daily-ish feed: which better reflects current construction diversions?

---

## Step 2–3: Core geometry and train positions (2026-12-05)

`src/core` is pure TypeScript with no three.js, shared by both views and the tests. `npm test` runs 52 tests.

### Coordinates

- The local ENU frame is centred on Marienplatz (48.1374, 11.5755). It's equirectangular, but uses the **WGS84 radii
  of curvature at the origin** (not a mean sphere), so it's no more complex and more accurate.
- Checked against an independently computed Vincenty geodesic: Marienplatz → Hauptbahnhof is 1194.86 m, and the
  error is < 0.5 m. Garching-Forschungszentrum (15.9 km, the network edge) is within 0.05 %. A mean-sphere
  equirectangular approximation would be off by about 0.3 %.
- LocAR's default projection is **spherical Mercator**, which at 48° N inflates distances by 1/cos(48°) ≈ **1.49×**.
  The AR view passes our local projection to LocAR instead, so both views share one frame.

### Depth profile

- Station depths come from `station-depths.json` and are fixed points. Between stations, depth is linearly
  interpolated by distance along track, with an optional `dip` (parabolic sag, 0 at stations).
- Vertices on non-tunnel OSM ways are pinned to 0 (surface) or +6 m (bridge; the bridge height is an assumption).
- A max-grade pass (4 %) raises tunnel vertices near portals, so the track ramps up instead of jumping from −12 m to 0.
  It only raises, never deepens, and stations stay fixed. The 4 % grade is an **assumption**; a typical U-Bahn ramp
  is 3.5–4 %, not verified for Munich.
- Ground is treated as flat (0). Munich is fairly flat in the centre, but the terrain rises toward the
  Isar terraces. Real depths "below ground" only make sense against a terrain model. **Open question.**

### Trains

- **Trips run on any line's track:** a train has both `line` (service) and `track` (geometry). For example, U8 runs
  on U2 track to Messestadt.
- **distanceAlongTrack** is always measured along the line polyline from its first vertex. `direction` only changes
  heading and the side of the track: each direction is offset 2 m to its **right-hand side** (Munich runs on the
  right). The 2 m is an assumption.
- **Motion:** a trapezoidal speed profile with 1.0 m/s² acceleration and braking (an assumption, not a sourced
  C2 figure). It falls back to smoothstep if the hop is too long to fit. Position holds during dwell.
- **Terminus:** GTFS has no `block_id` linking a train's arrival to its next departure, so a train stays visible
  for 60 s at the terminus and then disappears. The departing trip appears at its first departure. In reality it's
  the same physical train turning around.
- **Midnight:** all times are converted to epoch ms per service day (Europe/Berlin). Yesterday's trips running
  past 24:00 are picked up automatically. DST days follow the GTFS "noon minus 12 h" rule.
- **Live correction:** each departure is matched by line, station global ID, destination (normalised names) and
  planned departure within 2 min. Its delay applies from that stop onward. A later, smaller delay can't make time
  run backwards: each run takes at least 50 % of its scheduled time.
- **`isLive`:** MVG returns `realtime: false` for departures that have no realtime data, and the sample at
  10:26 Saturday had **realtime=false on every U-Bahn departure at Marienplatz**. So a matched departure only
  makes a train `isLive` when MVG says `realtime: true`. **Open question:** how often does the U-Bahn actually
  have realtime data? To be measured in Step 4.
- **Overlap:** after delays are applied, trains on the same track and direction are kept ≥ 150 m apart (follower is
  marked `held`). This only applies per OSM line geometry: a U1 and a U2 train on the shared Hbf–Kolumbusplatz trunk
  are not separated against each other.
- **Performance:** about 120 candidate trips, 41 visible trains (Saturday 10:43), **0.16 ms per frame** on the desktop
  CPU. A weekday midday has more.

### Area-of-interest polling (your grid idea)

`src/core/interest.ts`:

- The city is split into 250 m grid cells. The interest area is cells within 600 m, plus a 1.5 km cone (±45°) in
  the direction the camera faces.
- It polls stations in the area plus their **adjacent stations on each line** (where approaching trains last
  departed from).
- It's capped at 6 stations, ranked by distance, with in-front stations counted up to 40 % closer.
- **Hysteresis:** a station stays polled for 60 s after it leaves the area (up to 1.5× budget), so turning around
  doesn't churn requests.
- AR needs about 4–6 stations instead of the 22-station network list. The 22-station list is only for the desktop
  "whole network" mode.

---

## Step 4: Live proxy (2026-12-05)

- **Endpoint** (from `mondbaron/mvg` source, `src/mvg/mvgapi.py`): `https://www.mvg.de/api/bgw-pt/v3/departures`
  with params `globalId`, `limit`, `offsetInMinutes`, `transportTypes=UBAHN`. Verified with real requests; the sample
  is saved as `test/fixtures/mvg-departures-hauptbahnhof.json`. An unknown station returns `200 []`, not an error.
- **Response fields used:** `plannedDepartureTime`, `realtimeDepartureTime` (epoch ms, minute resolution), `realtime`,
  `delayInMinutes` (**only present when realtime is true**), `label` (U1…), `destination`, `cancelled`, `platform`.
  There's also a `tripCode`, which might allow exact trip matching in future; it's not in GTFS, so it's unused.
- **Realtime coverage:** Saturday late morning, 2–5 of ~20 U-Bahn departures per station had `realtime: true`
  (one AOI session: 159 matched, 24 realtime). Without realtime data, MVG just echoes the plan, so those trains stay
  "simulated". Cancellations do appear (a U6 to Alte Heide was `cancelled: true`).
- **Proxy** (`src/live/proxy-core.ts`, the same code for Vite dev middleware and the Netlify function):
  `GET /api/departures?station=<globalId>` → `{station, fetchedAt, ageMs, departures:[{line, destination, plannedMs,
  realtimeMs, delaySec, cancelled, realtime, platform}]}`. It caches each station for 30 s with in-flight de-duplication,
  allows at most 60 upstream calls per minute, serves stale data if upstream fails, and sends an identifying User-Agent.
- **Netlify caveat:** the cache lives per warm function instance, so cold starts re-fetch. That's acceptable at
  prototype volume; a shared cache would need Netlify Blobs or similar.
- **Client** polls at most one station per second, each station at most every 30 s, and drops data older than 3 min.

## Step 5: Desktop debug view

This is a developer tool only: it shows the whole network at depth, a time scrubber, the train list and click
inspection, plus the interest grid overlay with polled stations. **The product target is the phone AR view.**
Train size comes from the [Siemens C2 datasheet](https://assets.new.siemens.com/siemens/assets/api/uuid:600d2131-91e7-4826-acf9-8d437a5b53c9/siemens-mobility-metro-munich-datasheet-en.pdf):
length over couplers **115.06 m**, car width **2.90 m**. Height is **not in the datasheet**; 3.5 m is an assumption.
All trains are drawn as C2 sets, although older A/B/C1 stock also runs.

## Step 6–7: AR view, primary target iPhone Safari in portrait (2026-12-05)

**Status: built and checked in an emulated iPhone 14 viewport (Chromium, fake camera stream, fake GPS). Not yet run on
a real iPhone.** The first real-device test should check heading accuracy, FOV and permission prompts.

- **One tap, three permissions:** the Start button calls `DeviceOrientationEvent.requestPermission()` synchronously
  in the tap (iOS requirement), then constructs LocAR's `App`, which requests the camera, then starts GPS.
  LocAR's built-in permission dialog is disabled.
- **Heading on iOS** comes from `webkitCompassHeading` (LocAR handles this). Android uses `deviceorientationabsolute`.
  Phone compasses are typically off by 5–15° near steel and concrete, which is why there's a heading slider
  (now ±180°, stored in localStorage; see Step 8).
- **Projection:** LocAR gets our local projection instead of spherical Mercator (see Step 2), so AR and desktop share
  one frame. Scene content is offset so Marienplatz lands where LocAR expects it.
- **Calibration rotates the scene, not the camera.** LocAR smooths the camera quaternion with slerp each frame, so
  writing a heading offset into it would accumulate drift. Instead the content group is rotated around the camera.
- **FOV:** default horizontal FOV is 53° in portrait. That's an **assumption** for the iPhone main camera's short
  sensor side (26 mm-equivalent, 4:3), and LocAR then corrects for `object-fit: cover` cropping. There's a FOV slider
  (35–80°) because this varies by model and isn't verified yet.
- **Range:** tunnels are built in 150 m chunks; only chunks and trains within 500 m are shown.
- **Depth lines** run from each train up to ground level. (The faint ground grid that followed the user was removed on 2026-12-06: distracting, and the camera image already shows the ground.)
- **Live polling in AR** uses the grid/cone area of interest: 5 stations, plus up to 3 sticky. In tests it picked
  Marienplatz, Odeonsplatz, Karlsplatz, Lehel and similar when standing at Marienplatz.
- **Fake GPS:** Marienplatz, Odeonsplatz, Sendlinger Tor, Münchner Freiheit (coordinates from the OSM station nodes),
  selectable on the start screen or in Calibrate. `?fake=Odeonsplatz` preselects one.
- **Drag-to-look** only activates when no orientation events with values arrive. It exists so the view can be
  checked headlessly; it never triggers on a phone.
- **Bug found while testing:** `#start { display:flex }` overrode the `hidden` attribute, so the start screen would
  never have gone away on the phone. Fixed with a global `[hidden]{display:none!important}`.

### Running on the iPhone

- **Dev server:** `npm run dev` serves HTTPS on all interfaces (self-signed). On the iPhone, open
  `https://<laptop-ip>:5173/` (same Wi-Fi). Safari shows a certificate warning: Show Details → visit this website.
  Camera and motion should then work. **Not verified on a device**; if Safari refuses the sensors with the self-signed
  cert, use Netlify.
- **Netlify (recommended for the phone):** `npx netlify deploy --prod` (after `npx netlify login` / `init`).
  `netlify.toml` builds the site and deploys `/api/departures` as a function, served over real HTTPS.

### Accuracy expectations (to be measured)

- GPS in Munich's street canyons is typically 5–20 m. At 12 m depth, horizontal GPS error will dominate how well a
  tunnel lines up with the street above it. "Lock position" freezes GPS while standing still.
- Station depths were all placeholders (12 m) at this point; since Step 10 they are automatic estimates.

## Step 8: First real-device test and underground fixes (2026-12-05)

**URLs changed:** the AR view is now the home page (`/`), and the developer map moved to `/debug`.
Old `/ar.html` links redirect to `/` on Netlify.

### What happened at Alte Heide (U6, iPhone, deployed on Netlify)

- **Outside:** tunnel and trains were roughly where expected.
- **Going down to the platform, and on the train, it broke.** Three causes:
  1. **GPS is gone underground.** iOS falls back to Wi-Fi/cell positioning (50–1000 m accuracy) or stops delivering
     fixes. "Full signal" means mobile data, not GPS.
  2. **The compass is unreliable underground and in the train.** Steel, rebar and the traction motors bend the
     magnetic field by tens of degrees. That explains the "very sideways" view inside the train, even on the surface
     section.
  3. **The camera was always at street level.** Underground, the tunnel was drawn about 12 m below the user's feet
     instead of beside them.
- The "Powered by Netlify" badge covered the Calibrate button. You're removing the badge, so nothing changed in the
  app.

### Fixes (built, emulated, **not yet re-tested on the phone**)

- **GPS monitor:** the app now runs its own `watchPosition` and decides which fixes reach LocAR.
  - **good:** accuracy ≤ 30 m.
  - **weak:** worse accuracy.
  - **lost:** no good fix for 20 s.
  - Recovering from lost needs 2 good fixes in a row.
  - GPS errors 2 and 3 are expected underground, so they no longer show a popup.
- **Platform mode:** when GPS is lost within 150 m of an underground station (measured from the last good fix; tightened
  2026-12-06, see "Going down into a station"), the
  view snaps to that station's platform.
  - Eye height becomes rail height + 1.1 m (platform level with the C2 floor) + 1.6 m.
  - It exits automatically when GPS comes back.
  - Otherwise you get **frozen mode**: the position is held where GPS was last good.
  - A banner shows which mode is active.
  - **Snap to platform** (banner or Calibrate) does it manually (within 400 m) and stays until you tap Exit.
- **Compass held underground:** while GPS is good, the app records LocAR's iOS compass correction (`alphaOffset`).
  - When GPS is lost, it holds the average from 5–25 s before the last good fix, skipping the stairs.
  - Heading then follows the gyroscope only, which drifts slowly but isn't bent by steel.
  - iOS only: Android's absolute orientation has no separate correction to hold.
- **Align to track:** point the phone along the platform (either direction) and tap. The heading calibration is set so
  the tunnel runs exactly where you're pointing. This also works outdoors within 60 m of a track. The heading slider
  now covers ±180°.
- **Checked in Chromium with emulated GPS:**
  - At Marienplatz, accuracy dropping from 6 m to 300 m switched to platform mode (Marienplatz U3, eye at −9.3 m)
    after about 20 s.
  - Two good fixes switched back.
  - Manual snap, Align and Exit work.

### Backlog (your feedback from the train; not started)

1. **Ride mode:** on a train, follow the matched train along the track and render the tunnel from the inside, as a
   slightly transparent coloured tube you travel through. Needs:
   - working out which train you're on: the train near the last platform, departing around when GPS/motion says you
     left;
   - the line colour as the tube tint;
   - an inside-facing material (BackSide), with fog so the far end fades out.
2. **In-train heading:** traction motors distort the compass even on surface sections. In ride mode, the heading could
   come from the track direction plus the gyro instead.
3. **Platform mode currently stays at the platform after the train leaves.** Ride mode (1) replaces this. Until then,
   use Exit.
4. **Depth cues outdoors:** the tube reads as lying on the grass. Ideas: occlude it with a ground plane, shaft lines
   down to the tunnel, a dimmer/fogged tunnel by depth.

## Step 9: Entrances, clearer trains, station countdowns (2026-12-05)

### Entrances and lifts

Source: OSM `railway=subway_entrance` nodes and `highway=elevator` nodes in station stop_areas
(`scripts/entrances.ts`, output `data/build/entrances.json`).

- **633 entrances and 50 lifts.** All 100 stations have at least one.
- **Linking to a station:** 678 are linked through the station's `public_transport=stop_area` relation. 5 use the
  nearest station within 250 m. 6 are more than 250 m from any station and are dropped.
- **Tags:**
  - 420 have an exit letter (`ref`, e.g. "B"), and 270 are tagged step-free.
  - `name` is often a list of lines ("U3,U6,S1,…") rather than a name, so the label uses the station name.
  - No entrance is tagged exit-only (`entrance=exit`).
- **In AR (within 300 m):**
  - A pole with the standard German U-Bahn sign (white U on blue), or a blue lift sign.
  - A label within 150 m: station, "Exit B · step-free", and the lines.
  - A **dashed line from the foot of the pole down to the nearest point on the platform** (within a generic ±55 m
    platform), so you can see which end of the platform each entrance leads to.
  - The line ends at the placeholder platform depth.
- **Signs stay readable:** they keep their real size up close and grow with distance (at least ~3.5 % of the view
  height).

### Trains

- **Before:** about 80 % of trains have no realtime data, and those were thin wireframes in the line colour, which
  disappeared against the tube of the same colour.
- **Now every train is solid signal yellow (#ffd400).** No line uses yellow (lines are green, red, orange, teal,
  brown, dark blue). Each train has black edges and line-coloured ends.
  - Live trains are opaque; timetable-only trains are 60 % opaque.
- **In AR, a label floats above each train within 400 m:** "U3 → Moosach" plus "live" or "timetable".

### Station countdowns

- `nextArrivals()` in `src/core/trains.ts` is pure and tested.
  - It returns the next two trains per line and direction, using live delays where matched.
  - Trips ending at the station are skipped, since you can't board them.
  - The engine now keeps 30+ minutes of upcoming trips loaded.
- **Boards:**
  - **At a station** (within 60 m, or in platform mode): its board floats 15 m in front of you.
  - **Elsewhere:** up to 2 boards for stations within 700 m and 30° of your view direction, floating a few degrees
    above the horizon over the station.
  - The countdown shows `m:ss` under 10 minutes, `N min` beyond, and **now** while the train is in the station.
    Green means live data.
  - **Times** button hides the boards.
- **Merged stations:** OSM maps some interchanges as separate station nodes per platform level (Odeonsplatz U3/U6 and
  U4/U5, Sendlinger Tor). Stations with the same name within 400 m share one board, e.g. Odeonsplatz shows all
  8 directions.

### Station arrows and distances (2026-12-06)

- **Edge arrows:** small arrows at the screen edge point towards the 6 nearest stations within 1.5 km that are off
  screen. The station you're standing at is skipped.
  - ~~No labels~~ (changed 2026-12-06, your feedback: 4 unnamed arrows near Alte Heide were a
    puzzle). Each arrow now carries "Name · distance" on the screen side. An arrow is hidden while
    that station's board is on screen, so a station never shows both.
  - Boards now show out to 1.5 km (was 700 m), the same as the arrows, so turning towards any
    arrow brings up its board.
  - Arrows stay below the destination chip. Names along the top/bottom edge get one row each.
  - **Bug fixed:** while the docked board covered more than half the screen, arrows for stations
    behind you were placed hundreds of millions of px off screen. The screen centre was inside the
    keep-out zone, which flipped the sign of the edge maths. They're now placed from the centre of
    the free area (regression test in `test/pointers.test.ts`).
  - The nearest station's arrow is green and slightly larger; the others are white and fade with distance.
  - Stations behind you get a left or right arrow (the way to turn).
  - Arrows sharing an edge are spread apart so they don't overlap.
  - Placement maths is pure and tested (`src/core/pointers.ts`).
- **Distances:** countdown boards show the distance in their header. It's green when that board is the nearest
  station.
- The **Times** button hides both the boards and the arrows.

### Trains as six cars (2026-12-06)

- **Datasheet figures:** six cars, 115,060 mm over couplers, 2,900 mm wide, floor 1,100 mm above the rail,
  6 passenger doors per car (3 per side, 1,400 mm opening), open gangways about 1,600 mm clear width.
- **Each train is now drawn as six cars,** joined by narrower dark gangways, with 3 dark doors per side per car and
  the line colour on both cab ends.
  - Each train is merged into a few meshes, so it costs little more to draw than the old single box.
- **ASSUMPTIONS (not in the datasheet):**
  - Individual car lengths: the length is split equally into six cars of about 19.0 m.
  - Gap between car bodies: 0.8 m.
  - Door height (1.95 m) and even door spacing.
  - Total height of 3.5 m, as before.
- **Not known per train:** neither GTFS nor the MVG departures API says which vehicle type runs a trip, or whether
  it's a short 4-car train. Every train is drawn as a six-car C2. That's a good default: in your experience (2026-12-06) older trains are now very rare, and nearly every train is a modern six-car set.

## Step 10: Real terrain and automatic station depths (2026-12-06)

**Why:** on the phone the U6 shot up in a sudden kink north of Freimann. Cause: every track height
was relative to a flat street level (y = 0), bridges were a fixed 6 m above it, and the ramp from
tunnel to bridge was squeezed between whatever fixed points were nearby (up to **22 %** grade on
U6). Station depths were 100 hand placeholders.

### Terrain model
- Source: **DGM5**, the Bavarian 5 m bare-earth terrain model (no buildings or trees),
  © Bayerische Vermessungsverwaltung, www.geodaten.bayern.de, **CC BY 4.0**. Credited in the AR
  footer and the debug map footer.
- `npm run data` downloads the 1 km tiles within 700 m of the network (206 tiles, 32 MB, cached in
  `data/raw/dgm5/`), checks each against the official SHA-256 metalink, and samples them at full
  resolution for every track vertex, station and entrance (`ground` in the build files).
- The app gets a 25 m grid of the same tiles (`data/build/terrain.bin`, 644 KB, ~411 KB gzipped) to
  look up the ground under you and under everything it draws.
- Sanity check: Marienplatz 515.7 m, Freimann 499 m, Garching 475 m, Großhadern 547.5 m above sea
  level. Munich slopes down ~70 m from south-west to north-east, which the old flat model ignored.

### Track profile, now in absolute elevation
| Structure (from OSM) | Rule |
|---|---|
| Tunnel | straight line in absolute height between station track heights, at least **6 m cover** (assumption) |
| Surface | on the ground, may be raised onto an embankment where a ramp needs it |
| Cutting / covered (new, `cutting=yes` / `covered=yes`) | ground − 5 m (assumption) |
| Bridge | level between the abutments, at least **6 m** above the ground below (assumption: OSM has `min_height` on only 2 ways); end vertices may rise to meet the ramps |
| Everything | ramps limited to **4 %** (typical metro maximum) by raising, never lowering |

Result: every line's steepest grade is now ≤ 4.0 % (U6 was 22 %). The Freimann bridge (~440 m)
stays level across its dip instead of kinking.

In AR the scene is shifted so the ground where you stand (looked up again every 2 m) is at your feet.
Station boards, arrows, entrance poles and train depth lines stand on the real ground at their own
position, so a station up a slope appears higher. The HUD shows the ground elevation. The debug
map still shows depths relative to the ground above.

### Automatic station depths (track depth below ground)
`data/manual/station-depths.json` is now filled automatically on each `npm run data`:
1. **Hand values win.** Any entry whose `source` doesn't start with `AUTO:` is never touched.
2. **Wikidata "vertical depth" (P4511)** for the 7 stations that have it ('sourced'; treated as
   track depth, about ±1 m).
3. **OSM platform `level`** for the rest: depth ≈ 4 m + 5.5 m × |level|, fitted to the Wikidata
   stations (level −1 ≈ 9.5 m, −2 ≈ 15 m, −3 ≈ 20.5 m). **Typical error ±5 m.**
4. **Portal cap:** a station can't be deeper than 1 m + 4 % × distance to the nearest tunnel
   portal. Only Alte Heide hits this (20.5 → 13 m; portal 298 m away).
5. Stations whose track isn't a tunnel are at 0.

Counts: 7 Wikidata, 87 from OSM levels, 6 surface, 1 capped. Ignored on purpose: OSM `ele=480` at
Marienplatz (would mean ~37 m; that's the U3/U6 platform level mis-tagged as an elevation, or a
different datum).

### Measuring a station yourself (e.g. Alte Heide)
You said Alte Heide feels deeper than usual (two staircases down). 13 m track depth is about
platform floor 12 m below the street, which fits two flights. If you measure it, edit its entry:
```json
"node/…": { "name": "Alte Heide", "depth_m": 14.5, "source": "measured 2026-12-…: 2 flights × N steps × 17 cm + 1.1 m platform-to-rail", "confidence": "sourced" }
```
Measure from the street to the **rail**: count steps × rise (Munich steps ≈ 15–17 cm), or use the
iPhone barometer (e.g. a relative-altitude app, ±1 m), then add ~1.1 m for platform to rail. Then
run `npm run data` and redeploy. If a measured depth needs a ramp steeper than 4 % from the portal,
the build prints a warning (the portal cap only applies to estimates, never to your value).

### Depth log: measuring as you travel (2026-12-06)
A web page can't read the iPhone's barometer (Safari has no API for it), and GPS altitude is
gone underground, so depth can't be recorded fully automatically. Instead, measure on the spot:
- **Calibrate → depth box** shows the station it applies to: your platform in platform mode, or
  else the nearest underground station within 300 m. It also shows the current depth and where
  that figure comes from.
- Enter **street → platform floor** in one of these ways:
  - metres from an altimeter app: start it at street level and read the change on the platform;
    ±1 m;
  - the number of **steps** (× 0.16 m); escalators don't work for this;
  - a guess in metres.
  The app adds 1.1 m from the platform to the rail (assumption).
- The new depth applies at once: the tunnels are rebuilt, and the banner says "your measurement".
  The log is kept on the phone (localStorage) and survives reloads. **Undo last** removes the
  latest entry.
- Several measurements of one station are combined with the **median**. Altimeter readings win
  over step counts, and step counts over guesses.
- **Export log** opens the iOS share sheet (AirDrop, Mail, Files). Save the file as
  `data/manual/depth-log.json` (or send it to me). `npm run data` then writes the measurements into
  `station-depths.json` as hand values, and they override every estimate for everyone.
- The measurement belongs to one line's platform (e.g. Sendlinger Tor U1/U2 and U3/U6 are
  measured separately); the depth box names the line.

Suspicious estimates worth measuring first: **Karlsplatz U4/U5 31.5 m** (OSM level −5; the
Stachus basement levels probably inflate it), Hauptbahnhof and Marienplatz 26 m (level −4), and
Alte Heide 13 m (capped).

### Station boards while panning (2026-12-06)
Before, boards were only picked once a second, for stations within 30° of the view at that moment.
Panning quickly showed nothing until you stopped. Now every station within 700 m (up to 8) has its
board drawn once a second, and which ones are shown (up to 2 within 30°) is decided **every
frame**. A board appears the moment you turn to it. Your own station's board now follows smoothly
in front of you instead of jumping once a second.

### Tunnels fade into the distance (2026-12-06)
Tunnel lines used to stop dead 500 m away: they are built in 150 m pieces, and pieces further
than 500 m were simply hidden. Now a small shader thins and fades each tube with its horizontal
distance from you:
- Up to 250 m the tube is at full size and brightness.
- From 250 m to 1.5 km it shrinks to 30 % of its radius and fades out.
- Pieces are only hidden beyond 1.5 km, where they are already invisible.

These are first-guess values, set in `AR_TUNNEL.fade` in `src/render/objects.ts`. The debug map is
unchanged.

### Train front arrow and line badges (2026-12-06)
- **Flicker at the train ends:** the line-coloured end caps had their outer face in the same plane
  as the car's end face, so the two flickered (z-fighting). Worse on simulated trains, whose body
  is see-through. The caps are gone.
- **Line badges instead of colour:** a colour alone doesn't tell you the line, so each train now
  carries "U3"-style badges (white text on the line colour, white rim) like the station boards:
  - on both end faces;
  - on each side of every car;
  - on every car roof, because from the street you mostly look down at trains.

  Roof badges alternate direction per car, so half of them read upright whichever way the train
  is going. All badges float 3 cm off the body, so nothing shares a plane.
- **Front arrow:** a 3D arrow (shaft + cone, about 5.6 m) in the line colour, 1 m ahead of the
  front, points the way the train is travelling.

### City centre and airport landmarks (2026-12-06)

Two amber pins, so a visitor always knows which way the centre and the airport are, in the camera
and in the map:

- **City centre = Hauptbahnhof.** It's placed at the Hauptbahnhof U-Bahn station's position from the
  network data, so it isn't the exact main hall, but it's close enough to represent the centre.
- **Airport.** It's placed at Munich Airport's published reference point, 48°21′14″N 11°47′10″E (as
  given on Wikipedia), between the terminals and about 28 km NE of Marienplatz. This is an assumed
  point, good enough for "which way" and the distance.
- **On screen:** the pin is a label (name, then the place and its distance) on a line down to the
  spot, ending in a dot. The line is 90 px in the camera view and 46 px in the map, and it shortens
  so the label never goes up into the badges.
- **Off screen:** an amber edge arrow shows the name and distance. Landmarks are shown at any
  distance, and they're the only arrows in the map.
- **Close by:** a pin is hidden within 150 m of the spot.
- **Layering:** pins are drawn above station names and arrows, but below the top badges and the
  bottom sheet.
- **The idea:** like a stargazing app, but for a city. Point the phone and it names what's there
  (stations, trains, the centre, the airport), even through buildings or behind you.
- **Not handled:** Earth's curvature (about 60 m of drop at 28 km, about 0.1° in view).

### Settings: layers on and off (2026-12-06)

"Advanced" became **Settings**, a sheet like Tickets:

- **Show (top):** a switch for each layer: City centre, Airport, Station arrows, Other stations' boards,
  Train labels, Entrances, Streets (map), Station names (map). Everything starts on, and choices are
  saved in localStorage (`mvg-ar.layers`). New layers go into `src/ar/layers.ts`.
  - With train labels off, your train (and a missed one) still keeps its label.
  - With boards off, your own station's docked board still shows.
- **Advanced (bottom):** HUD, Lock and Calibrate, as before.
  - Calibrate closes the sheet and opens the sliders at the bottom of the screen, so you can line
    things up while looking. They now have a Done button.
  - The HUD stays until you switch it off.
- **Data and credits** moved here from under the button bar, to free up that space.
  - The map draws OpenStreetMap streets, and OSM asks for a credit visible on the map itself. So the
    map view keeps a tiny, faint "© OpenStreetMap" in its bottom-left corner.

### Your train on a stick (2026-12-06)

The "your train" / "missed" label used to be a sprite in the 3D scene. Station names are HTML drawn
over the scene, so they covered it (seen on the phone: "Nordfriedhof" over "Garching-Forschungszentrum").

It's now an HTML pin in the same layer as the landmark pins, drawn above station names and arrows:

- **The pin:** the line badge, the destination and "your train" (green) or "missed" (red, fading out
  with the train). A stick runs down to a dot on the train itself, so you can see where it is even
  when the 3D train is small or hidden.
- **Stick length:** 64 px in the map and 80 px in the camera view, shorter near the top badges.
- **Where:** it shows in both views, within the highlighted-train range, and only while the train is
  on screen.
- **How:** `TrainLayer.domMarks` turns the sprite off for marked trains and lists them in
  `TrainLayer.marked`.
- **Unchanged:** ordinary trains keep their sprite labels, and the debug map is unchanged.

### Start screen (2026-12-06)

- **One tap asks for everything:** Start asks for motion (the compass), camera and location together,
  so you can allow them all at once. iOS only asks for motion from a tap, so a start tap can't be
  avoided the first time.
- **Skipped when it isn't needed:** on load, the app asks for motion without a tap. Once motion has
  been allowed, iOS answers straight away, so the app goes straight in with no start screen. How
  long iOS keeps that answer isn't documented and hasn't been measured on the phone.
- **Moved to Settings › Advanced:** the location picker (fake GPS) moved into Calibrate, and the
  desktop debug map link moved there too. `?fake=Marienplatz` still works for testing.
- **Drag-to-look:** the fallback for computers without a compass now starts counting only after
  motion is allowed, so it can't switch on while the start screen waits.
- **Camera and location are remembered by Safari, not by the page.** To stop Safari asking every
  time, use the aA button in the address bar, then Website Settings, then set Camera and Location to
  Allow. Or set them for all sites in the Settings app, under Safari.

### Map: pinch to zoom (2026-12-06)

- **Pinch:** two fingers anywhere on the map zoom it, from 0.2× (close in) to 3× (far out). A mouse
  wheel does the same on a computer. Safari's own page zoom is blocked while the map is shown.
- **Range:** zoomed out, the map draws further (more trains, tunnels and names), up to the streets'
  extent (4.3 km).
- **Your train's pin:** in the map it's no longer limited by the camera's distance. Zoomed out, the
  camera is several km up, so the pin would have vanished.
- **Station names don't overlap:** your destination wins, then the nearer station, and the rest are
  hidden until there's room. Zoomed out, central stations crowd together.
- **Note:** commit b592f70 had run prettier over `src/ar/main.ts` with default settings (double
  quotes, different wrapping). The next commit restores the file's own style; there is no formatter
  config in the repo.

### Map: you sit lower when looking towards the horizon (2026-12-06)

On the phone, looking towards the horizon kept you in the middle of the screen. The whole view
ahead was squeezed into the top half, and the bottom half showed the ground behind you.

- **Now:** you sit lower the more you look up, like a sat-nav: about 80% of the way down near the
  horizon, just below the middle when looking straight down.
- **How:** the camera keeps its height and pitch and moves forward along your heading. It's placed
  exactly, so the line to you lies the chosen amount below the centre of the view.
- **Tried first, and dropped:** pitching the camera up. That moved the horizon down too and left
  empty sky across the top half.
- **Further ahead:** the map draws further by the same distance it moves forward, up to 5 km. The
  streets are now built to 5.3 km.
- **The ball:** it's sized by its real distance from the camera, so it doesn't balloon when the
  camera is close.

### Recent destinations (2026-12-06)

- **Recent list:** every destination you pick is saved, newest first, up to 8 (`src/core/recents.ts`,
  localStorage `mvg-ar.recents`). With the search box empty, "Where to?" shows them as a "Recent"
  list. A tap picks one again; ✕ removes it.
- **Stale entries:** entries for stations that no longer exist in the data are skipped when loading.
- **Addresses (item 9):** an entry will also keep where the place itself is, so the app can later
  show the walk from the station.

### Journeys with changes (7b, 2026-12-06)

**Planner** (`src/core/journey.ts`, pure):
- It's round-based like RAPTOR, over the next 2 hours of trips, with live delays where the feed
  has them (`Engine.plannerTrips`). Round k gives the earliest arrival everywhere with at most k
  rides, so there's a best journey for 0, 1 and 2 changes.
- Stations are grouped by name, so Odeonsplatz's two platforms count as one station.
- **Change time:** 3 minutes.
- **Choosing a journey:** the fewest changes wins, unless that arrives more than 10 minutes or 30%
  of the trip's length later than the fastest, whichever is larger (`pickJourney`). These are
  assumptions, to tune.
- **Where you start:** from your station if you're at one. Otherwise from any station within
  1.5 km in a straight line, with walking at 4.5 km/h and a 1.3× detour factor. So a slightly
  further station with a direct train can beat the nearest one.
- **No doubling back:** the search changes wherever the timing first works. On the real timetable
  that meant riding the U6 one stop past Münchner Freiheit to Giselastraße, then taking the U3 back
  through Münchner Freiheit. `earlierChanges` moves each change to the earliest station both trains
  share, with at least 90 s to change. It's the same trains and the same arrival time.
- **Checks on the Monday 09:00 timetable:**
  - Studentenstadt → Marienplatz: U6, direct.
  - Studentenstadt → Olympiazentrum: U6 then U3.
  - Kieferngarten → Hauptbahnhof: one change.

**In the app:**
- **Under the destination chip:** "🚶 5 min to Nordfriedhof · [U6] Münchner Freiheit ›
  [U3] Olympiazentrum · 09:28", replanned every 20 s.
- **Boards:** each station's board marks the ride the plan takes from there ("Münchner Freiheit ·
  2 stops · change to U3"). Other stations say "Your route leaves from Nordfriedhof."
- **"Your train"** is the train for the first ride.
- **Map:** the stations where you start and change get a green outline, and their names win over
  others.

**Not yet:**
- ~~The route isn't drawn on the tunnels.~~ Done, see G1.
- On the train, the plan only moves on once your position does: see 7c below.

### Address search (item 9, 2026-12-06)

- **Search:** "Where to?" now also finds addresses and places (shops, hotels, restaurants) with
  **Photon** (photon.komoot.io), komoot's free geocoder built on OpenStreetMap data.
  - It allows search-as-you-type. OSM's own Nominatim forbids autocomplete on its public server.
  - Search runs 350 ms after typing stops, and an older search is cancelled.
  - Results are limited to the Munich area (bbox 11.36–11.79 E, 48.06–48.25 N) and biased towards
    Marienplatz.
  - Each result shows its nearest U-Bahn station and the distance.
  - Credited under the results: "Search by Photon (komoot) · © OpenStreetMap contributors".
- **Privacy:** the typed text goes to komoot's server. That's in the nature of address search;
  station and landmark search stays on the phone.
- **Planning to an address:**
  - **Last station:** any station within 1.5 km of the address can end the trip, counting the walk
    from it. The planner picks the station (fewest changes first, as for 7b), so the trip can end
    at a station a bit further away if that saves a change.
  - **The destination station** becomes the one the plan picked, and boards mark trains to it.
  - **Summary:** it shows the walk at the end: "… [U6] Giselastraße · 🚶 3 min · 09:20".
  - **Close by:** within 700 m of the address it just says "It's a 9 min walk from here."
- **Recent list:** addresses are saved there with their coordinates and show as "Address or
  place".
- **Not yet:** walking directions themselves (street routing). Times use a straight line × 1.3 at
  4.5 km/h.

### Best exit (7d, 2026-12-06)

When the destination is an address or place, the plan now says which exit to take and which end
of the train to ride in: "… [U6] Giselastraße · north-east exit, back of train · 🚶 3 min".

- **Which exit:** the OSM entrance (not a lift) nearest the place, straight line. Lifts are left
  out because stairs or escalators are the usual way up; step-free routing isn't done.
- **Name:** OSM entrance names are mostly useless: 231 of 292 are just the station's own name
  ("U-Bahnhof Giselastraße"), and many others describe a lift ("Verbindet Oberfläche mit
  Zwischengeschoss"). Those are dropped. "Ausgang Richtung Domagkstraße" becomes "Domagkstraße".
  Otherwise it's a compass direction from the station node ("north-east exit"). The letters in OSM
  `ref` (A, B…) aren't shown: I don't know that they're on the signs.
- **Which end of the train (heuristic, unverified):** the exit's position along the direction
  the train comes in (previous station → this one), measured from the station node, taken as the
  platform's middle. More than 20 m ahead = front, 20 m behind = back, otherwise middle (not
  shown). Assumes the stairs to an exit rise near that end of the platform, which is usual but not
  always true, and that the OSM station node sits mid-platform.
- **Pin:** a green "Your exit" pin (same kind as the city-centre pin, green edge arrow when off
  screen), in the camera and on the map, once you're within 1.5 km of it. It stays shown right
  next to the exit, unlike the landmarks.
- **Not for station destinations:** with no place to aim for there's no "best" exit.

### Your pins (item 10, 2026-12-06)

Places you want to find again from anywhere, like your hotel.

- **Adding one:**
  - "📌 Pin where I am" in "Where to?" (empty search) asks for a name ("Hotel" suggested) and pins
    your current position. Handy when you're standing at the hotel.
  - 📌 next to an address result, or next to a recent address, pins that place (tap again to
    unpin).
- **Seeing them:** violet pins, the same kind as the city-centre pin (edge arrow when off screen),
  in the camera and on the map, at any distance. Hidden within 150 m, as for the landmarks.
  Settings › "Your pins" switches them all off.
- **Using them:** listed first in "Where to?" with distance and nearest station; tap to go there
  (planned like an address, with the best exit), ✕ to remove.
- Stored on the phone only (localStorage `mvg-ar.pins`, at most 10).

### Tap to identify (item 11, 2026-12-06)

Tap a train or a station, in the camera or on the map, for a small card over the view. It isn't
modal: you keep looking, it updates every second, and it goes away with ✕ or a tap on nothing.

- **Train:** line and where it's going, live or scheduled position (and minutes late), the next
  stop and when it gets there (or "At … now"), where it ends and when, and how many stops are left.
  "Goes to <your destination>" when it does.
- **Station:** its lines, how far and roughly how long a walk (straight line × 1.3), the next four
  departures, and "Go to <station>" to make it the destination.
- **What counts as a tap:** finger down and up within 500 ms, moving less than 12 px (so dragging
  and pinching don't trigger it). The nearest train or station within 40 px of the finger wins.
  Trains count as 12 px nearer, so tapping a train standing in a station gets the train. On the
  map, a station's name label is a target too.
- In the camera, only stations within 1.5 km can be tapped: further ones bunch up on the horizon,
  and tapping the sky kept picking one.
- Boards, buttons and the other panels keep their own taps.

### On the train: when to get off (7c, 2026-12-06)

Underground nothing tells the phone where the train is, so ride mode follows the train's
timetable (delay-adjusted when there's live data). It can be a little off, more so with no live
data.

- **Starting it:**
  - Tap a train, then "I'm on this train".
  - Or by itself: you're on a platform (platform mode, so underground), and the train the plan
    picked leaves your station. That's an assumption, so the strip says "you're on it?" with a
    "Not on it" button. A train you say you're not on is never assumed again.
- **The strip** (under the journey summary, replacing the platform banner):
  - On the way: "Get off at Olympiazentrum · 4 stops · 09:13", "next: Bonner Platz in 2 min".
  - Amber: "Next stop: Olympiazentrum, get off · arrives in 1 min".
  - Green: "Get off here: Olympiazentrum".
  - With an address destination it adds the exit tip from 7d ("ride at the back, north-east
    exit"); at a change, "then U3 → Moosach, leaves 09:18".
  - Without a destination on that line it counts to the end of the line.
- **Where you are:** underground (not in GPS mode) your position moves with the train's
  timetable position, at the height of its floor. The docked board waits until you arrive. In the
  camera your own train is hidden (you'd see its walls). The plan isn't recalculated while you
  ride.
- **Getting off:** once the train leaves your stop, the ride ends and you're put on that
  station's platform. At a change, the next leg then starts the same way when its train leaves.
  "Not on it" or ✕ puts you back on the platform you were on.
- **Checked** in Chromium, Monday 09:03 at Münchner Freiheit (platform mode) to Olympiazentrum.
  The ride started when the planned U3 left. The strip went 4 → 3 → 2 stops, then amber, then green
  at 09:13. You were then on the U3 platform at Olympiazentrum.
- **Not yet:**
  - The view from inside the tunnel is the normal tube, seen from within (backlog "Ride mode" 1).
  - Above ground, the GPS position is used and the train isn't followed.
  - No vibration or sound at "next stop" (Safari doesn't support vibration).

### Leave in N min, arrived (Q1, Q2, 2026-12-06)

- **Leave:** when the journey starts with a walk of 2 min or more, the summary leads with
  "Leave in 5 min" (amber at 1 min: "Leave now"). That's the train's departure minus the walk, so
  it runs late if you walk slower than 4.5 km/h, or if the streets wind more than ×1.3. It counts
  down every second; the plan itself is still recalculated every 20 s.
- **Arrived:** within 60 m of an address, or at the station for a station destination (not while
  riding), it says "You've arrived at …" with **Done**, which clears the destination. Nothing
  clears it by itself, in case you're only passing.

### Step-free (Q3, 2026-12-06)

- **Settings › Travel › Step-free** (off by default). With it on, the best exit (7d) is the lift or
  wheelchair-accessible entrance (OSM `wheelchair=yes`) nearest the place. Lifts are named by
  direction ("north lift").
- **None mapped:** if the station has no step-free way out mapped, it falls back to the nearest
  exit and says "(no step-free exit mapped)". OSM lift coverage in Munich is good but not
  complete.
- **Example:** at Giselastraße, step-free picks the one wheelchair entrance, the north exit, over
  the nearer north-east stairs.
- Lifts are also used without the switch when a station has nothing but lifts mapped.
- **Not yet:** the planner doesn't avoid stations without lifts, and changes between platforms
  aren't checked for step-free access.

### Station shafts (Q4, 2026-12-06)

Backlog 4 said the tube "reads as lying on the grass". Each underground station now has a shaft:
a dashed line plus a slim see-through pillar (1.6 m wide) in its line colour, from the platform up
to street level, and a ring on the street. Seen from a few hundred metres, the tunnel visibly
hangs below the shafts.

- **Which stations:** 196 shafts in all. A station gets one when the track is more than 4 m below
  the terrain model. Stations sharing a node within 30 m share one.
- **Entrances** still have their own dashed links within 300 m.
- **Not yet:**
  - A ground plane that hides the tube behind the street surface (the grid you removed was a
    version of that).
  - Fogging the tunnel by depth.

### Your route along the tracks (G1, 2026-12-06)

- **Groundwork:** `pathAlong(net, stationIds, line)` in `src/core/network.ts` gives the track a
  train takes through a list of stations, as points every 10 m on its running side. Each hop uses
  a line that has both stations, preferring the train's own, so the U8 finds the U2 track.
  `nearestOnPath` finds where on it you are. The heading on the train (G2/B1) and the ride view
  (B2) build on this.
- **Drawn:** each ride of the plan is a bright tube in its line colour along the tunnel, at train
  height. It's drawn first and without depth, so it shows through the ground but trains and the
  see-through tunnels draw over it. It runs from where you get on to where you get off.
- **Width:** thin in the camera (2.2 m, inside the tunnel). On the map it's 18 m, doubling with
  each zoom-out step, so it reads at city scale.
- **Settings:** "Your route" switches it off. It's redrawn when the plan changes (every 20 s at
  most), and not at all while you ride.
- Real-data tests check that the path runs Münchner Freiheit → Giselastraße → Universität on the
  U6, heading south, with no gaps over 15 m, and north for the reverse trip.

### Lining up on the train (G2, B1 first step, 2026-12-06)

- **G2:** while riding underground, the app keeps the bearing your train is travelling (from its
  model's orientation on the track).
- **B1, first step:** the ride strip has **Line up**. Point the phone along the carriage and tap.
  The picture is aligned to the train's current direction, not the boarding platform's (which can
  be round a curve). After that the held compass plus the gyroscope carry the heading, as on the
  platform.
- **Not yet (rest of B1):** re-aligning by itself. The app can't tell which way the phone points
  inside the carriage without the compass. A later idea: on long straight stretches, assume the
  phone stays still relative to the train, and correct gyro drift from the track bearing.

### Station view (S1, 2026-12-06)

Your idea: once you're down in a station the map and AR views stop helping. GPS has gone and the
signs do the guiding. So losing GPS close to an underground station is taken to mean you've
arrived at it, and the app turns into that station's timetable.

- **When:** in platform mode, meaning GPS was lost at a station's entrance or over its platform
  (see "Going down into a station" below; it was 150 m from the station) (or you
  tapped "I'm on a platform"). It goes away when GPS comes back. It also goes while you're on a
  train, when the ride strip takes over, and comes back at the station you get off at.
- **What:**
  - **Your train**, in the words on Munich's signs: "U3 Richtung Moosach · 4 min", "Follow the
    signs: U3 Richtung Moosach", where to get off and how many stops.
  - **On the last ride:** which end of the train and which exit.
  - **At a change:** "Then change to U3 Richtung Moosach (09:18)".
  - **If another line uses the same platform edge:** a warning to check the number on the train.
  - **Backup:** "Miss it? The next one is in 9 min".
  - **Every other departure** below (line, direction, next two times), then the shared-platform
    notes.
- **At your destination station:** "You've arrived at Olympiazentrum. Follow the "Ausgang" (exit)
  signs", plus the exit from 7d for an address.
- **Back to AR:** "Camera view" switches back for this station; "Timetable" on the platform
  banner brings it back.
- **Battery:** the 3D scene isn't drawn while the station view is up.
- **Checked** in Chromium: Münchner Freiheit (platform mode) to Olympiazentrum. The station view
  showed the U3 card, then the ride strip, then the arrival screen at Olympiazentrum. Unit tests
  cover the content (your train, a replacement when the planned trip is gone, the shared-platform
  check by next stop).
- **Assumptions:**
  - "Losing GPS near a station = in the station". If you lose GPS in a street canyon near a
    station, you get the timetable anyway, which still isn't wrong.
  - Signs say "Richtung" + the end of the line; the headsign we show comes from the timetable
    data, and it's usually the same as on the signs.

**S2, seeing the station (research only, not started).** A real in-station overlay would need
the phone to know where it is from what the camera sees: a visual positioning system. That means
3D scans or maps of every station to match against, done in advance and kept up to date. Google
and Apple only offer this outdoors (from Street View-style imagery), and neither covers U-Bahn
interiors. Doing it for 100 stations is a mapping project, not an app feature. Cheaper partial
steps, if ever wanted:
- read the sign text with on-device OCR (e.g. spotting "U3 Richtung Moosach" or a line number in
  view and highlighting it);
- count stairs/escalator rides with the motion sensors.
The flat view is the practical answer for now.

### Going down into a station: 20 m from an entrance, not 150 m (2026-12-06)

Your feedback: 150 m was far too loose, well within the range where you're still looking for the
entrance. Platform mode (and with it the station view) now starts only if the last good GPS fix
before GPS was lost was:

1. **at an entrance:** within 20 m of an entrance or lift of an underground station (OSM has 683
   of them); or
2. **over the platform:** within 60 m of the platform's middle along the track and 12 m either
   side. That covers entrances inside buildings, or ones missing from OSM.

Otherwise losing GPS just pauses your position, as before ("frozen" mode).

- **Why 20 m and not 10 m:** phone GPS in the street is good to roughly 5–15 m, and the last good
  fix is from a few seconds before the stairs. 10 m would often miss. Worth tuning on the phone.
- **Why not distance to the station point:** that's the middle of a ~120 m platform, and entrances
  are usually towards the ends, 50–80 m from it.
- **Tested** with real data at Giselastraße:
  - at entrance B, or 12/8 m off it: yes;
  - at the station node, or 50 m along the platform: yes;
  - 100 m east or north of the entrance, or 40 m to the side of the platform: no.
- Tapping "I'm on a platform" still finds a station within 400 m (you're telling it).

### Station mode starts on GPS loss itself (2026-12-06, replaces the 20 m rule above)

Your call: base it on GPS loss alone. That's the one thing we can measure reliably: it drops
when you go down the stairs. Above-ground stations keep GPS, so they keep the AR view. Only
underground, where AR becomes useless, does the app switch.

- **Lost:** no good fix (≤30 m accuracy) for 10 s. It was 20 s; shortened so the switch comes
  about when you reach the bottom of the stairs.
- **Which station:**
  1. the one whose entrance (20 m) or platform you were at, from the rule above, which is the
     most precise;
  2. else the nearest underground station within 500 m of the last good fix.
  With none in reach (you've lost GPS inside a building somewhere), the position is just held
  as before.
- **Back:** two good fixes in a row return to the normal view.
- **Checked** in Chromium: GPS went to 300 m accuracy about 250 m from Münchner Freiheit's
  entrances. The station view for Münchner Freiheit came up 5 s later (10 s after the last good
  fix). With good fixes again, the AR view was back within a second.
- **Trade-off:** a short dropout in the street (under a bridge, a deep street canyon) can now
  bring up the timetable of the nearest underground station for a moment. That's harmless, and
  GPS returning switches back.

### Seeing U signs in the camera (2026-12-06, started)

The idea (user, from a test at Alte Heide): when the camera sees one of the big blue U signs,
lock the drawn entrance onto it, instead of relying only on GPS and the compass. In their
screenshot the real sign was at x ≈ 423 px and the drawn "Exit D" at x ≈ 810 px, about 20°
apart. The first part, finding the signs in a frame, is done. Using a match to correct the
heading isn't wired in yet.

**Detector** (`src/core/signs.ts`, pure, about 3.5 ms per frame at 320 px wide). It has two
paths, and their hits are merged:
- **Blue blobs:** roughly square, with light pixels shaped like a U inside (strokes left, right
  and bottom, blue in the top middle).
  - "Light" means part way from the sign's own blue to the brightest pixel in the box, so it
    still works at dusk and in haze.
  - Under 14 px the notch blurs shut. There the letter only has to be enclosed by the sign's
    blue instead.
- **The letter itself:** a light, U-shaped blob with blue in its notch and a ring of blue
  around it. This catches signs whose blue runs into blue sky or a blue wall, and signs whose
  frame is too faint to hold the blue together.

**Photo bank** (`data/manual/signbank.json`, `scripts/signbank.ts`):
- 1056 openly licensed photos, found through Openverse (Flickr; CC0, PD, CC BY and CC BY-SA
  only). The photographer, licence and page are kept for each one. The photos themselves aren't
  in git: `fetch` downloads them.
- 54 of the photos have 57 hand-labelled signs: Munich, plus Berlin, Hamburg, Vienna and
  Cologne for other angles, lighting and styles. The rest are negatives: stations, streets,
  murals, posters.
- `eval` runs every photo at 320 px wide, and every labelled one also washed out (45 % towards
  grey), dark (×0.45) and at half size.
- Wikimedia Commons refused downloads from this environment (HTTP 429), so its ~700 candidates
  aren't in the bank. The bank is mostly tourist photos: signs straight on, in good light. Frames
  from a phone held while walking will be blurrier.

| | before | now |
|---|---|---|
| square signs found (original / washed / dark / half size) | 17 / 16 / 0 / 11 of 24 | 18 / 11 / 9 / 17 |
| all labelled signs, original | 30 / 57 | 39 / 57 |
| false hits on ~990 photos without a sign | 1519 on 380 photos | 50 on 42 photos |

- **Still missed:**
  - free-standing 3D letters (Berlin, Vienna; not used in Munich);
  - signs cut off by the frame;
  - most signs in the washed and dark variants.
- **False hits are rare but there:** blue shop signs with a white symbol, a blue "P", blue
  stickers. That's why a hit will only count near an entrance the map says is there, and only
  once it holds still across several frames.

**Next:** grab camera frames (about 320 px, about 5 a second) and match hits to the drawn
entrance signs within about 25°. When the difference holds steady for a second, turn the
scene by it, as a correction on top of the compass calibration. Show a small "locked" mark
while it's in use.
- Caveat: close to an entrance, a GPS position error also shows up as an angle. Turning the
  scene fixes that entrance and slightly misplaces the far-away ones. For a single entrance in
  front of you, that's the right trade.

### Trains bend round curves (2026-12-06)

- A train was one rigid 115 m box placed at its centre, so on a curve it cut across the inside
  of the bend, and on the zoomed-in map it looked wrong.
- Now each of the six cars sits on the track at its own distance (its offset from the train's
  centre, along the line) with its own heading and grade, and each gangway is stretched between
  the front of one car and the back of the next. The train's group still sits at its centre
  with the centre's heading, so labels, tapping, pins and ride mode are unchanged; the cars are
  placed in that group's frame. The glow for your / a missed train is per car, and the arrow
  sits ahead of the front car.
- Check: on the curves around Münchner Freiheit, trains on screen bend up to about 15° from
  the last car to the first, and the gangways stay closed (they stretch from 1.0 m to about
  1.5 m on the outside of the bend).

## Open questions / next steps

1. **Re-test on the iPhone:** go down to a platform and check the banner, the snap, Align, and whether the held compass
   stays stable.
2. **Real station depths:** you're filling these in. The pipeline never overwrites them.
3. Terrain: depth below **ground** needs ground elevation (it varies by ~20 m across the city). A DEM could fix this.
4. Consider using MVG's `tripCode` for exact live matching if GTFS ever exposes the same ID.
