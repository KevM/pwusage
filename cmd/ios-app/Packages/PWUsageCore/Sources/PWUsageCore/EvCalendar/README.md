# EvCalendar

Pure-Foundation domain for the calendar-driven EV charging forecast:

- `EvCalendarContracts`: wire models mirroring `/api/site/[id]/ev-calendar/*` (subscriptions with masked host only, Next-2-Charges plan, Bill Outlook summary, optional calendar sync summary, transient map stops, and trip overrides).
- `CarDrivingUnits`: conversions and presets between canonical `mi/kWh` and `Wh/mi`, `km/kWh`, `kWh/100km`, plus `#tag` normalization.
- `EvChargeNotificationPlanner`: pure local-notification scheduling rules (48-hour `D1` window, quiet hours, once-per-charge-cycle dedupe, per-charge/day totals only, Smart Shift deep link).
- `EvPlanSnapshot` / `EvSavedTrip`: the last forecast and a trimmed trip list, saved so the page opens without a wait. Saved without `detectedCharge`; trips hold no distance, kWh or coordinates. `isUsable(for:now:)` says whether a car's saved plan can still be shown.
- `EvForecastState` and `SmartShiftAnswerSource.resolve`: which answer a job shows (server plan, on-device estimate, or waiting). A car matches its plan by `vehicleJobId == job.id` only. A loaded plan expires like a saved one (a charge window's end, or the end of the day it was made in the site's zone, counting from `generatedAt`); `EvForecastExpiry.swift` finds the next and the latest expiry so the app can fetch a new plan once.
- `EvTripSummary`: the next three planned trips and the planned / location-not-found counts.
- `EvMapFit`: the map region that holds home and the trips' stops (35% around them, at least 0.02 degrees, the short way across the 180 degree meridian). Pure; points are never stored.
- `EvTripForecast.stableKey`: the one trip-identity rule, shared by saved trips and the app's rows.
- `CalendarLinkRules`: the phone's check of a pasted calendar link, mirroring the server's `normalizeCalendarUrl` (webcal → https, no username or password, not a provider's web page), and `isCalendar` for the start of a feed. The fetch (`CalendarLinkChecker`) and the problem lines (`CalendarLinkRules+Messages.swift`) stay in `PWUsage/State/EvCalendar/`.

**App side**

- `PWUsage/Networking/PWUsageAPI+EvCalendar.swift`: HTTP client over `EvCalendarAPI`.
- `PWUsage/State/EvCalendar/EvChargeNotificationScheduler.swift` & `DashboardCoordinator+EvCalendar.swift`: `UNUserNotificationCenter` bridge and coordinator state (`evForecastState`, `evTrips`, `refreshEvTripsIfNeeded`). Notifications and the detected-charge prompt read only a loaded forecast, never a saved one.
- `PWUsage/State/EvCalendar/EvMapStops.swift` & `DashboardCoordinator+EvMapStops.swift`: trip stops and home, in memory only (Apple Maps terms: not `Codable`, never saved or logged), dropped at sign-out and home switch. `refreshEvMapStopsIfNeeded(force:)` runs one request at a time, owned by the coordinator (a caller going away never cancels it, and a caller that finds one running waits for its answer; only sign-out, a home switch or losing the calendars cancel it), reuses an answer for 30 minutes, and fetches early only when a planned trip was not among the fetched ones or on `force` (a trip leaving the plan needs no fetch), and waits 5 minutes after a failure. `refreshEvTripsIfNeeded(force:)` owns its request the same way.
- `PWUsage/State/EvCalendar/EvPlanStore.swift`: the `EvPlanSnapshot` on disk (`EvPlans/`, one file per account and home, protected and not backed up). Removed at sign-out by `SolarSessionCleanup`.
- `PWUsage/Views/LoadTiming/`, `PWUsage/Views/Bill/BillPlannedEvCard.swift`, `PWUsage/Views/Settings/EvCalendarSettingsView.swift`: Smart Shift EV card + MapKit planned stops (`LoadTiming/Page/SmartShiftTripMap.swift` is the map on the page, with its list over the map in one column and beside it from 640 pt; `LoadTiming/Trips/` is the full-screen map of every trip, with its list sheet and the change queue; it reads the page's in-memory stops), Bill Outlook callout, and calendar settings.
- `PWUsage/Demo/DemoCalendar.swift`, `DemoCalendar+Plan.swift` and `DemoAPI+EvCalendar.swift`: the demo's trips and its small stand-in for the server's planner, in memory.

**Tests:** `Tests/PWUsageCoreTests/EvCalendar/`.
