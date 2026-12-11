# Demo home with cars, a calendar and trips — plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans.

**Goal:** the demo and the App Store screenshots show Smart Shift with cars, trips and the map.

**Spec:** `docs/superpowers/specs/2026-12-11-demo-smart-shift-trips-design.md`

**Constraints:** iOS only; lint clean with no new exceptions; no compiler warnings; Swift Testing; copy follows
`docs/voice-and-terms.md`; public places only.

**Review focus:** any hour of the day (the charge must end before the first trip); a level edited to the target;
slow (Level 1) charging longer than Off-peak; a car added or deleted in the demo; the calendar removed.

- [x] **1. Cars.** `DemoAPI.starterJobs()`: Family SUV (`car`) and Commuter (`commuter`) first, then the other
  starters. Tests: `DemoSmartShiftJobsTests`.
- [x] **2. Calendar and plan.** `Demo/DemoCalendar.swift`, `Demo/DemoAPI+EvCalendar.swift`. Tests:
  `DemoCalendarTests` (story at every hour, level edits, slow charging, skip/combine/ignore/restore, stops match
  trips, calendar removed, links refused).
- [x] **3. Isolation.** `DemoSession` sets its own `evPlanStore` and no scheduler. Tests that used `DemoAPI` as
  "an API without calendars" get their own stub. Test: `DemoSessionTests`.
- [x] **4. Screenshots.** `AppStoreScreenshots`: `05-trips` after Smart Shift, later shots renumbered.
- [x] **5. Docs and verification.** README demo and screenshot sections, EvCalendar README; lint, full tests, and
  a look at the captured shots on iPhone, iPad and Duo.
