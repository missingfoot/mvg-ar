# FINDINGS: Munich U-Bahn x-ray AR feasibility

Running notes, updated after each step. Newest facts win; dates are when they were checked.

## Summary so far

| Area | Status | Notes |
|---|---|---|
| OSM track geometry | ✅ works | All 8 lines stitched with zero gaps from PTv2 route relations |
| OSM stations | ✅ works | 100 subway stations, all linked to stop positions via `stop_area` relations |
| GTFS timetable | ✅ works | MVV Gesamt feed; all 14,632 U-Bahn trips routed onto OSM track, 0 unmatched stops |
| Station depths | ⚠️ placeholders | 100/100 placeholders, waiting for real figures |
| Live departures | ✅ endpoint verified | see Step 4 |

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
