# EvCalendar

Pure-Foundation domain for the calendar-driven EV charging forecast:

- `EvCalendarContracts`: wire models mirroring `/api/site/[id]/ev-calendar/*` (subscriptions with masked host only, Next-2-Charges plan, Bill Outlook summary, transient map stops, and trip overrides).
- `CarDrivingUnits`: conversions and presets between canonical `mi/kWh` and `Wh/mi`, `km/kWh`, `kWh/100km`, plus `#tag` normalization.
- `EvChargeNotificationPlanner`: pure local-notification scheduling rules (48-hour `D1` window, quiet hours, once-per-charge-cycle dedupe, per-charge/day totals only, Smart Shift deep link).

**App side**

- `PWUsage/Networking/PWUsageAPI+EvCalendar.swift`: HTTP client over `EvCalendarAPI`.
- `PWUsage/State/EvCalendar/EvChargeNotificationScheduler.swift` & `DashboardCoordinator+EvCalendar.swift`: `UNUserNotificationCenter` bridge and coordinator state.
- `PWUsage/Views/LoadTiming/`, `PWUsage/Views/Bill/BillPlannedEvCard.swift`, `PWUsage/Views/Settings/EvCalendarSettingsView.swift`: Smart Shift EV card + MapKit planned stops, Bill Outlook callout, and calendar settings.

**Tests:** `Tests/PWUsageCoreTests/EvCalendar/`.
