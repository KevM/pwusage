# Demo home with cars, a calendar and trips — design

## Intent

Demo mode is what App Review, people without a Tesla account and the App Store screenshots see. `DemoAPI` has no
calendar API, so the demo's Smart Shift falls back to the plain estimate: no car battery, trips or map. The shared
Smart Shift page (#581, #584, #587) can't be shown or marketed. Give the sample home cars and trips.

## Goals

- "Cedar House" has two cars, Family SUV and Commuter, and ten days of made-up trips around Austin.
- The whole feature works: switching cars, the page's map, the full-screen map with day and trip focus and routes,
  changing the battery level, skipping, combining and ignoring trips. Changes reset with the demo.
- The story holds whatever the real day or hour, like the rest of the demo: Family SUV should plug in when
  Off-peak starts in three hours; Commuter needs no charge.
- Screenshots show the new page, plus one of the full-screen map with a route (iPhone, iPad and Duo).

## Non-goals

- The demo on the web, and the real charge planner inside the demo.
- Linking a calendar in the demo: a link a person pastes is theirs, so it is refused with a message and not kept.

## Anti-goals

- A real person's place. Pins are public places, and "home" is a public park.
- Any side effect on the real app: the demo schedules no charging reminder and saves no plan beside real ones.

## Approaches

1. **Calendar data in `DemoAPI` (picked).** One source for the demo, App Review and the screenshots.
2. Data only in the screenshot run: leaves App Review and the demo without the feature.
3. The server's planner ported to the demo: much more work, with little to see for it.

## How

- `DemoCalendar` (value type): the trips, the person's overrides, and a small plan worked out from the car's own
  job (level, target, size, charging speed) and its planned trips. A car whose battery holds its trips above its
  20% floor is covered; otherwise it charges to its target from the next Off-peak start.
- `DemoAPI: EvCalendarAPI`, answering from it. The first car keeps the id `car`.
- `DemoSession` gives the coordinator its own plan store, in the session folder, and no reminder scheduler.
- Map tiles and routes come from Apple, so the screenshot run needs a network. Offline, the rest still works.
