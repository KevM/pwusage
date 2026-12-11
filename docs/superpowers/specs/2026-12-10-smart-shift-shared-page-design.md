# Smart Shift: one shared page for every job (iOS)

Date: 2026-12-10 · Status: approved 2026-12-10

Mockups (open in a browser; sample data): [portrait](assets/smart-shift-shared-page/portrait.html) ·
[landscape](assets/smart-shift-shared-page/landscape.html) ·
[switcher](assets/smart-shift-shared-page/switcher.html) (option 2, the title menu, was picked).
Where a mockup and this document differ, this document wins.

## Why

Smart Shift should answer "when should I plug in, or start this job?" for a homeowner who isn't technical.
Today the car card from PR #574 is crowded with abbreviations and kWh figures, hides its trip map behind a
row, scatters small icon buttons, and buries switching jobs under "Try another job". Cars with a calendar and
all other jobs use two unrelated designs, and the wrong one often flashes when the app opens.

## Goals

1. The answer comes first, in plain words. The main page has no kWh, cushion, bank or billing-cycle text.
2. Every job uses the same page.
3. Switching jobs is always in reach, from the title.
4. A car's trips and map are on its page.
5. Opening the app never shows one answer and then replaces it with one from a different calculation.

## Non-goals

- A redesign of the web app's Smart Shift, or any API change. The web changes only how it remembers the selected job.
- Changes to either calculation (the on-device estimator or the server's charge planner).
- Dragging trips, editing calendar events, or routes drawn between stops.
- Mac- or Duo-specific screens. They get the width rule below and nothing more.

## Anti-goals

- Two layouts that can drift apart again.
- Plain words that overstate certainty. Estimates keep "about" ([voice guide](../../voice-and-terms.md)).
- Losing the bank chart. It moves; it isn't deleted.
- Saving Apple Maps data (coordinates, distances, or kWh worked out from them) on the phone.

## How it works today (origin/main, 29f57089)

- `LoadTimingView+Presentation.screenContent` picks between `jobCard` (the `SmartShiftVerdictView` design) and
  `EvCalendarForecastSection.unifiedHeroCard`, using `activeCalendarVehiclePlan`.
- **Cause of the flash:** `DashboardCoordinator.evCalendarForecast` is memory-only and starts `nil`. Until the
  request returns, a car gets `jobCard`, priced by the on-device estimator, which can name a different time.
- The card shows two battery ranges: now → target in the header, and predicted-at-plug-in → target below.
- `EvCalendarForecast.vehicles` already holds every car's plan.
- Trips and map stops are fetched only when the trips sheet opens. On a server cache miss, `map-stops`
  downloads the calendar again and geocodes every trip.
- Pull to refresh already forces a calendar sync (`loadTimingDetailAppeared(manual: true)`), so the sync button is
  redundant.

## Approaches

1. **One shared page (picked).** One layout owns the order, spacing, switcher, toolbar and width rule. Each
   kind of job supplies its words and one supporting section. Larger change, because the non-car screen and
   many of its tests are rebuilt.
2. **Restyle the two screens to match.** Quicker and safer for non-car jobs, but every later change is made
   twice and they drift again.

Rejected early: a redesign of the car page only, because it leaves the mismatch.

Also decided: the switcher is a **menu in the title**. A row of job buttons is one tap fewer but costs a line of
height on every page. A list of all jobs as the tab's first screen was turned down in favor of a switcher.

## The page

Top to bottom, in one column:

1. **Notices**, only when something needs attention (see Notices).
2. **Answer card:** headline, savings line, one supporting line.
3. **Battery card** (cars only).
4. **Supporting section:** trips for a car with a calendar; start times for everything else.
5. **"How this is worked out"** row, which opens the details sheet.

The billing cycle, "Energy usage through", "Calculated", "Updated" and forecast credit lines leave the page for
the details sheet.

### Which answer a job shows

| Job | Answer | Supporting section |
| --- | --- | --- |
| Car whose server plan has a charge, or status `covered`, `no_driving`, `insufficient_time`, `exceeds_capacity` | server plan | trips |
| Car with a calendar but another status (such as `missing_efficiency`) | on-device estimate | start times, plus the prompt that fixes it ("Set Efficiency") |
| Car without a calendar | on-device estimate | start times, then the "Plan around your calendar" invitation |
| Any other job | on-device estimate | start times |

This is the same rule as `activeCalendarVehiclePlan`.

### Answer copy

Server plan:

| Case | Headline | Savings | Supporting line |
| --- | --- | --- | --- |
| Charge ahead | "Plug in at 7:00 PM", "Plug in tomorrow at 7:00 PM", "Plug in Wed at 7:00 PM" | "Save about $7.56" when ≥ $0.25 | "Covers your trips through Sat, Dec 19" |
| Inside the charge window | "Plug in now" | same | same |
| `covered` | "No charge needed" | none | "Enough for your next 10 days of trips" |
| `covered`, but the car has no calendar trips | "No charge needed" | none | "Enough for your usual driving" |
| `no_driving` | "No trips planned" | none | "Nothing on your calendar for the next 10 days" |
| `insufficient_time` with no charge | "Plug in now" | none | "Your next trip is soon" |
| `exceeds_capacity` with no charge | "Charge to 100%" | none | "Your trips need more than a full battery. Plan a stop to charge." |

The planner counts a car's everyday miles as driving, so a car can be `covered`, or have a charge planned, with an
empty calendar. Choose the line by the number of planned trips: with none, a planned charge says "Covers your usual
driving through Sat, Dec 19".

If the plan has a second charge, the answer card adds one quiet line: "Next charge: Sat at 9:00 PM".

On-device estimate:

| Case | Headline | Second line |
| --- | --- | --- |
| A later start saves money | "Start tomorrow at 8:00 AM", using the job's verb; cars say "Plug in …" | "Save about $0.78" |
| Now is best | "Start now" / "Plug in now" | "No cheaper time today" |
| Now is nearly as good as tomorrow | "Start now" | "Waiting until tomorrow only saves about $0.10" |
| Safety rule picks a dearer start | "Start tomorrow at 8:00 AM" | "Costs about $0.40 more than now, but protects your Peak energy" |
| No safe start | "Start tomorrow at 8:00 AM" | "The least risky time. A cloudy week could still cost you more." |
| Blocked | "Can't compare times right now", or "Already charged" at the target | the existing reason, reworded where it uses "observations", "bank" or "horizon" |

The job's name isn't in the headline because it's the page title.

### Battery card

- "Battery now: about 70%" with **Edit**, a bar, and "Charges to 80%" ("At your 80% target" once there). "about" is dropped when the level was
  entered by the owner and no estimate has replaced it.
- The level is the server's estimate when there is one, otherwise the job's saved level. The predicted level at
  plug-in appears only in the details sheet.
- Edit opens the existing `CarQuickEditSheet` for this car. Its row of cars goes away: the title menu does that.
- The sheet opens at the level the card shows, not the job's older saved level. Setting a level must reach the server
  even when it equals the saved one, so an owner can correct an estimate back to it. `updateCarCharge` drops such
  an edit today. Opening and closing the sheet without touching it sends nothing.

### Start times section

Title "Compare start times". The existing tiles (time, price, "Mostly Off-Peak") with the suggested one outlined.
They are no longer buttons on the page. With only one choice there is one tile.

### Trips section

The card shows the next three trips (title, weekday and time) and "See all 7 trips". Excluded and skipped trips
aren't in the three or in the count.

- **Location not found:** the server skips these trips, so the plan doesn't cover them. The card says so in one quiet
  line, "1 trip has no location we could find", which opens the full list. There the trip is dimmed with its reason.
  `reasonLabel` must learn the server's real values (`location_not_found`, `over_driving_limit`).
- **No planned trips:** the section keeps a "See all trips" row, so an excluded trip can be brought back.

**PR 1** shows the list alone, and "See all" opens today's trips sheet.

**PR 2** puts the map under the list:

- One card of fixed height. The map fills it, and the list sits over its lower part on a translucent background.
- The opening view fits home and the three trips inside the part of the map the list doesn't cover.
- Tapping a trip highlights it and pans so that the trip **and home** fit in the uncovered part. Tapping it again
  goes back to all three. The pin shows the trip's name.
- Only taps move this map; dragging on it scrolls the page. Tapping the map opens the full-screen map.
- Apple's logo and legal link stay visible above the list.
- If a planned trip has no stop in the response, tapping it highlights the row and leaves the map where it is.
- If stops can't load, the card shrinks to the list alone. No error is shown on the page.

### All trips, full screen (PR 2)

- The map fills the screen. The list is a sheet that drags between small, medium and large, grouped by day, over a
  map that can be dragged and zoomed. Swiping the list scrolls it rather than growing the sheet, and tapping a trip
  while the sheet is at large brings it down to medium, so the map is in sight.
- Tapping a trip behaves as above. Tapping a day's heading fits that day's stops, which replaces today's row of
  day buttons. "Show All" resets the view.
- While a day or trip is in focus, the other trips shrink to small gray dots with no name.
- A picked day or trip also shows its suggested driving routes: the way there for a trip on its own, and the whole
  loop for combined trips. Pins never wait for a route, and a route that can't be found is simply not drawn.
- Skip, include, combine, separate and ignore-place stay as swipe actions and long-press menus, with the same
  queueing as today. Miles and kWh may appear here, as they do now.

## Switching and toolbar

- **Title menu:** the title is the job's name with a chevron. The menu lists every job with its icon and a
  checkmark, then "Manage Jobs". Each job has its short answer as a second line, with no "at" so it fits ("Wed 7:00 PM"). Today the
  other jobs are priced only when the selected one has a comparison; price them regardless. A job with no answer
  has no second line. This replaces "Try another job", the job picker sheet and the "better job" hint.
- With one job, the title is plain text. With none, it is "Smart Shift" over the "Add a Job" card.
- When the headline scrolls under the bar, the title shows the answer in small text under the job's name.
- **Toolbar:** Battery Saver stays, and still steps aside while the tab bar shows a running session. The gear
  becomes a ••• menu: "Edit <job>" (full settings), "EV Calendars" (cars), "Manage Jobs".
- The tab keeps its name, Smart Shift.

### Who a switch affects

Today every switch, on iOS and on the web, saves the selected job for the whole home, so one person switching cars
changes the page for everyone. **Decided by the owner:** a switch affects only that phone or that browser.

- **iOS** remembers the pick per home on the phone and never writes the home's selection. This covers every way to
  pick a job: the title menu, Manage Jobs, saving a job, and opening a reminder. Cleared at sign-out.
- **Web** remembers it per home in a cookie, so the server renders the right job at once. Browser storage would show
  the wrong job first, which is the flash this work removes. `handleSelectJob` stops sending `selectedId`.
- **First visit, or the picked job is gone:** open the first job in the home's own order, which Manage Jobs controls.
- **Shared as before:** the jobs, their order, charge levels and settings.
- The stored home selection is no longer read for what to show. `ev-charge-detection` uses it, then the home's "last
  car", to order its guess about which car just charged; both
  can go stale once switches stop being saved, so use the home's job order instead. The prompt already lists every plausible car, so the guess only sets which comes first.
- Leave the database columns and the `selectedId` request in place to keep this free of a migration. Removing
  them is a follow-up in `TODO.md`, replacing its "Per-user selection" entry.

## Details sheet

One sheet, with a first section that depends on the answer:

- **On-device estimate:** the tiles as buttons, the "Distance to net zero" chart with its tap, return and
  reduced-motion behavior intact, then the sheet's current contents.
- **Server plan:** for each charge, the time window, predicted battery at plug-in → target, kWh, rate period,
  export cushion and grid kWh, cost, and what charging right before the trip would cost. **No bank chart here:**
  it describes the on-device estimate, which can suggest a different time.
- **Both:** billing cycle, data freshness, last calendar sync, forecast notes with the solar settings button,
  forecast credit link, and "Copy diagnostics" where it exists today.

The page's forecast notes also move here.

## Notices

Above the answer card, at most one at a time, in this order:

1. Saved data is out of date, or the plan couldn't be refreshed.
2. A calendar problem, with a button to its settings.
3. A detected charge: "Did you just charge your Ioniq 5?" with "Yes, about 78%" and "No". With more than one
   candidate: "Which car did you just charge?" with one button each and "Neither". It appears on any job's page.

"Remind me before charging" stays as a button in the answer card until the owner answers the permission prompt.
`SolarLocationInvitationCard` stays below the supporting section.

## Opening without a flash

- Save the last `EvCalendarForecast` and a trimmed trip list per site, and restore both with the other launch data.
- The saved trip list holds only: stable key, car, title, date, start and end, excluded, combined, and skip reason.
  **Never** distance, kWh, home or stop coordinates. The plan's per-day and per-charge totals are fine to save.
- Clear both at sign-out, on account deletion, and when the last calendar is removed. Make the write impossible
  after sign-out, as `LoadProfileStore.invalidate()` does for jobs. Use file protection, since titles are personal.
- Demo mode has no calendar API. Treat that as a home without calendars: its car shows the on-device estimate, not
  the loading state, and nothing is saved. Demo trips and a demo map are out of scope.

What a car shows:

| State | Page |
| --- | --- |
| Saved plan whose charge window hasn't ended | saved plan at once, replaced when the new one lands |
| Saved plan with no charge, from today | same |
| Saved plan that has expired | loading state |
| Never loaded a forecast | loading state |
| Request failed, saved plan still valid | saved plan and the "couldn't refresh" notice |
| Request failed, nothing valid saved | on-device estimate, with that notice |
| Loaded, and the home has no calendars | on-device estimate, and remembered so the next launch doesn't wait |

Non-car jobs never wait for the calendar forecast. The loading state has the page's shape (title, menu, gray
blocks), so nothing jumps.

Loading trips on the page must stay cheap:

- Fetch trips only for a car with a calendar, while its page is on screen.
- Keep map stops in memory for the session and reuse them for up to 30 minutes. Refetch sooner only when the trip
  set changes or on pull to refresh.
- Switching between cars reuses the same response, which covers every car.

## Wide layout

- At a content width of **640 pt or more** (inside safe areas and any sidebar), the page splits in two. Left: answer,
  battery, trips list, details row; it scrolls. Right: the map, which stays put. For other jobs, the right side is
  the start times.
- It depends on width alone, not rotation, device or size class: most iPhones in landscape still report a compact
  width. Home's two-column rule requires a regular size class, so it can't be reused as is.
- **iPhone Duo and Mac** move between the layouts live as they fold or resize. The selected job, highlighted trip,
  open sheet and map position survive the change.
- In the split, the map isn't inside the scrolling part, so it can be dragged and zoomed.
- All trips: the sheet becomes a panel on the left.
- Accessibility text sizes always use one column.
- PR 1 puts the trip list on the right until the map arrives.

## Accessibility

- Every control is at least 44 pt. Trip rows are buttons with a selected state and the hint "Shows this trip on the map".
- VoiceOver reads the answer card as one element, and the map has a summary label. Nothing is available only by map.
- Reduce Motion replaces panning with an immediate change.

## Copy and translation

Add "plug in" and the new page lines to `docs/voice-and-terms.md`, and correct its note that the bank chart is on
the Smart Shift screen. The German draft (#575) touches the same files; this work goes first and #575 catches up.

## Delivery

1. **PR 0, the pick (web, small):** per-browser selection and the charge-detection change. Independent of the others.
2. **PR 1, the page:** per-phone selection, shared layout, title menu, ••• menu, copy, details sheet, notices, saved plan, width split,
   trips as a list.
3. **PR 2, the map:** map under the trips, tap to pan, full-screen map and panel.

Tests first, per repo practice. Cover: which answer each job shows, every row of the copy and state tables, the saved
copy (round trip, expiry, sign-out, no map fields), the width rule, per-phone and per-browser picks, and the map fitting calculation. Check by eye
on an iPhone in both orientations at default and largest text, an iPad, and once each on a Mac window and the Duo
simulator while resizing. Dragging and MapKit's uncovered-area behavior need a real device before PR 2 leaves draft.

## Left to the builder

Type and file names, how the title menu is built (iOS 18 is the minimum), card heights, spacing, animation
timing, and the wording of reworded blocked messages within the voice guide.
