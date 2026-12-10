import Foundation
import PWUsageCore

enum DashboardPresentation {
    /// Narrowest content width, in points, at which Home splits into two columns:
    /// enough for Live power beside Today on iPad landscape with the sidebar up.
    static let homeTwoColumnMinimumWidth: Double = 700

    /// Home goes two-column only when there is room for it. A compact size class
    /// or an accessibility text size keeps the single column, whatever the width.
    static func homeUsesTwoColumns(width: Double, isRegularWidth: Bool, isAccessibilitySize: Bool) -> Bool {
        isRegularWidth && !isAccessibilitySize && width >= homeTwoColumnMinimumWidth
    }

    enum PowerSource: String, CaseIterable, Identifiable {
        case solar, home, grid, battery
        var id: Self { self }
        var title: String {
            switch self {
            case .solar:
                String(localized: "home.dashboard.powerSource.solar", defaultValue: "Solar")
            case .home:
                String(localized: "home.dashboard.powerSource.home", defaultValue: "Home")
            case .grid:
                String(localized: "home.dashboard.powerSource.grid", defaultValue: "Grid")
            case .battery:
                String(localized: "home.dashboard.powerSource.battery", defaultValue: "Battery")
            }
        }
    }

    enum PowerRole: Equatable {
        case supplying, receiving, idle, unknown
    }

    struct PowerCard: Equatable, Identifiable {
        let id: PowerSource
        let watts: Double?
        let role: PowerRole
        let detail: String
    }

    struct PowerFlow: Equatable {
        var supplying: [PowerCard]
        var receiving: [PowerCard]
    }

    /// The four readings one card row shows, with the source state they share.
    struct PowerReadings: Equatable {
        let solarPower: Double
        let loadPower: Double
        let batteryPower: Double
        let gridPower: Double
        let sourceTime: Date?
        let isUnavailable: Bool
    }

    static func powerFlow(_ readings: PowerReadings, now: Date = .now) -> PowerFlow {
        let isCurrent = !readings.isUnavailable && readings.sourceTime.map {
            let age = now.timeIntervalSince($0)
            return age >= 0 && age <= 15 * 60
        } == true
        let sources: [(PowerSource, Double)] = [
            (.solar, readings.solarPower), (.home, readings.loadPower),
            (.grid, readings.gridPower), (.battery, readings.batteryPower)
        ]
        let cards = sources.map { powerCard(source: $0.0, watts: $0.1, isCurrent: isCurrent) }
        var result = PowerFlow(supplying: cards.filter { $0.role == .supplying },
                               receiving: cards.filter { $0.role == .receiving })
        // Inactive cards occupy spare slots, but their placement never assigns a flow role.
        for card in cards where card.role == .idle || card.role == .unknown {
            if result.supplying.count <= result.receiving.count {
                result.supplying.append(card)
            } else {
                result.receiving.append(card)
            }
        }
        return result
    }

    private static func powerCard(source: PowerSource, watts: Double, isCurrent: Bool) -> PowerCard {
        let flowUnknown = String(localized: "home.dashboard.powerFlow.flowUnknown", defaultValue: "Flow unknown")
        guard isCurrent, watts.isFinite else {
            return PowerCard(id: source, watts: watts.isFinite ? abs(watts) : nil,
                             role: .unknown, detail: flowUnknown)
        }
        let idle = String(localized: "home.dashboard.powerFlow.idle", defaultValue: "Idle")
        let role: PowerRole
        let detail: String
        switch source {
        case .solar, .home:
            if watts < 0 {
                role = .unknown
                detail = flowUnknown
            } else if watts == 0 {
                role = .idle
                detail = idle
            } else {
                role = source == .solar ? .supplying : .receiving
                detail = source == .solar
                    ? String(localized: "home.dashboard.powerFlow.producing", defaultValue: "Producing")
                    : String(localized: "home.dashboard.powerFlow.using", defaultValue: "Using")
            }
        case .grid, .battery:
            if abs(watts) <= 50 {
                role = .idle
                detail = idle
            } else {
                role = watts > 0 ? .supplying : .receiving
                detail = source == .grid
                    ? (watts > 0
                        ? String(localized: "home.dashboard.powerFlow.importing", defaultValue: "Importing")
                        : String(localized: "home.dashboard.powerFlow.exporting", defaultValue: "Exporting"))
                    : (watts > 0
                        ? String(localized: "home.dashboard.powerFlow.discharging", defaultValue: "Discharging")
                        : String(localized: "home.dashboard.powerFlow.charging", defaultValue: "Charging"))
            }
        }
        return PowerCard(id: source, watts: abs(watts), role: role, detail: detail)
    }

    struct LoadTimingSummary: Equatable {
        let title: String
        let rate: String?
        let balance: String?
        let message: String?
        let accessibilityLabel: String
        var isBanked = false
    }

    enum BatteryDirection: Equatable {
        case charging
        case discharging
        case idle
    }

    static func batteryDirection(powerWatts: Double) -> BatteryDirection {
        if powerWatts < -50 { return .charging }
        if powerWatts > 50 { return .discharging }
        return .idle
    }

    /// The charge bands and the charging bolt, kept here rather than on the view so the mapping is
    /// unit-testable. A `nil` charge is an unknown reading, not a full battery: it draws the blank
    /// outline, matching the TRMNL renderer (unfilled when `soc` is null). The charging bolt is
    /// omitted for the same reason — a bolt beside a blank battery asserts flow that the blank
    /// fill denies.
    static func batterySymbol(powerWatts: Double, stateOfCharge: Double?) -> String {
        guard let stateOfCharge else { return "battery.0percent" }
        let isCharging = batteryDirection(powerWatts: powerWatts) == .charging
        let level: String
        switch Int(stateOfCharge.rounded()) {
        case ..<13: level = "0percent"
        case 13 ..< 38: level = "25percent"
        case 38 ..< 63: level = "50percent"
        case 63 ..< 88: level = "75percent"
        default: level = "100percent"
        }
        // SF Symbols draws a bolt only on the full battery; other bands keep their fill.
        return isCharging && level == "100percent" ? "battery.100percent.bolt" : "battery.\(level)"
    }

    /// Server-uppercase names (`OFF_PEAK`) become English display casing mirroring the web;
    /// deferred to the Task 10 glossary decision — test-locked, do not change logic.
    static func tariffPeriodTitle(_ name: String) -> String {
        guard !name.isEmpty,
              name.utf8.allSatisfy({ (65 ... 90).contains($0) || $0 == 95 }) else {
            return name
        }
        return name.lowercased()
            .split(separator: "_", omittingEmptySubsequences: false)
            .map { String($0.prefix(1)).uppercased() + String($0.dropFirst()) }
            .joined(separator: "-")
    }

    static func batteryDescription(stateOfCharge: Double?, powerWatts: Double) -> String {
        let direction: String
        switch batteryDirection(powerWatts: powerWatts) {
        case .charging:
            direction = String(localized: "home.dashboard.batteryDirection.charging", defaultValue: "Charging")
        case .discharging:
            direction = String(localized: "home.dashboard.batteryDirection.discharging", defaultValue: "Discharging")
        case .idle:
            direction = String(localized: "home.dashboard.batteryDirection.idle", defaultValue: "Idle")
        }
        guard let stateOfCharge else {
            return String(localized: "home.dashboard.batteryDescriptionUnknownCharge",
                          defaultValue: "Battery --, \(direction)")
        }
        let percent = Int(stateOfCharge.rounded())
        return String(localized: "home.dashboard.batteryDescription",
                      defaultValue: "Battery \(percent, format: .number.precision(.fractionLength(0)))%, \(direction)")
    }

    static func power(_ watts: Double) -> String {
        let magnitude = abs(watts)
        if magnitude >= 1_000 {
            let kilowatts = watts / 1_000
            return String(localized: "home.dashboard.powerKilowatts",
                          defaultValue: "\(kilowatts, format: .number.precision(.fractionLength(1))) kW")
        }
        let rounded = Int(watts.rounded())
        return String(localized: "home.dashboard.powerWatts",
                      defaultValue: "\(rounded, format: .number.precision(.fractionLength(0))) W")
    }

    static func energy(_ kWh: Double) -> String {
        TodayEnergyPresentation.energy(kWh)
    }

    static func currency(_ amount: Double?, code: String, locale: Locale = .current) -> String {
        guard let amount else {
            return String(localized: "home.dashboard.unavailable", defaultValue: "Unavailable", locale: locale)
        }
        return amount.formatted(.currency(code: code).locale(locale))
    }

    static func loadRate(_ amountPerKwh: Double?, code: String, locale: Locale = .current) -> String {
        guard let amountPerKwh else {
            return String(localized: "home.dashboard.unavailable", defaultValue: "Unavailable", locale: locale)
        }
        if code == "USD" {
            return loadRateInCents(amountPerKwh, locale: locale)
        }
        let rate = currency(amountPerKwh, code: code, locale: locale)
        return String(localized: "home.dashboard.loadRatePerKilowattHour",
                      defaultValue: "\(rate)/kWh", locale: locale)
    }

    /// The one-decimal energy magnitude, pre-rounded half away from zero to match the
    /// `NumberFormatter` rounding this replaced; FormatStyle alone rounds half to even.
    private static func roundedEnergy(_ kWh: Double) -> Double {
        (abs(kWh) * 10).rounded() / 10
    }

    static func liveLoadBalance(_ cycleNetExportKwh: Double?, locale: Locale = .current) -> String {
        guard let cycleNetExportKwh else {
            return String(localized: "home.dashboard.noBankYet", defaultValue: "No bank yet", locale: locale)
        }
        let magnitude = roundedEnergy(cycleNetExportKwh)
        if cycleNetExportKwh > 0 {
            return String(localized: "home.dashboard.liveLoadBalance.banked",
                          defaultValue: "Banked \(magnitude, format: .number.precision(.fractionLength(1))) kWh",
                          locale: locale)
        }
        if cycleNetExportKwh < 0 {
            return String(localized: "home.dashboard.liveLoadBalance.owed",
                          defaultValue: "Owed \(magnitude, format: .number.precision(.fractionLength(1))) kWh",
                          locale: locale)
        }
        return String(localized: "home.dashboard.liveLoadBalance.even",
                      defaultValue: "Even \(magnitude, format: .number.precision(.fractionLength(1))) kWh",
                      locale: locale)
    }

    static func liveLoadBalanceAccessibilityLabel(_ cycleNetExportKwh: Double?, locale: Locale = .current) -> String {
        guard let cycleNetExportKwh else {
            return String(localized: "home.dashboard.noBankYet", defaultValue: "No bank yet", locale: locale)
        }
        let magnitude = roundedEnergy(cycleNetExportKwh)
        if cycleNetExportKwh > 0 {
            return String(
                localized: "home.dashboard.liveLoadBalance.bankedAccessibility",
                defaultValue: "Banked \(magnitude, format: .number.precision(.fractionLength(1))) kilowatt-hours",
                locale: locale)
        }
        if cycleNetExportKwh < 0 {
            return String(
                localized: "home.dashboard.liveLoadBalance.owedAccessibility",
                defaultValue: "Owed \(magnitude, format: .number.precision(.fractionLength(1))) kilowatt-hours",
                locale: locale)
        }
        return String(
            localized: "home.dashboard.liveLoadBalance.evenAccessibility",
            defaultValue: "Even \(magnitude, format: .number.precision(.fractionLength(1))) kilowatt-hours",
            locale: locale)
    }

    static func loadRateAccessibilityLabel(_ amountPerKwh: Double?, code: String, locale: Locale = .current) -> String {
        guard let amountPerKwh else {
            return String(localized: "home.dashboard.loadRateAccessibilityUnavailable",
                          defaultValue: "Cost per kilowatt-hour unavailable", locale: locale)
        }
        if code == "USD" {
            let (value, usesTenths) = loadRateCents(amountPerKwh)
            if usesTenths {
                let format = FloatingPointFormatStyle<Double>.number.precision(.fractionLength(0 ... 1))
                return String(localized: "home.dashboard.loadRateAccessibility.usdTenths",
                              defaultValue: "\(value, format: format) cents per kilowatt-hour", locale: locale)
            }
            return String(
                localized: "home.dashboard.loadRateAccessibility.usdWhole",
                defaultValue: "\(value, format: .number.precision(.fractionLength(0))) cents per kilowatt-hour",
                locale: locale)
        }
        let rate = currency(amountPerKwh, code: code, locale: locale)
        return String(localized: "home.dashboard.loadRateAccessibility.currency",
                      defaultValue: "\(rate) per kilowatt-hour", locale: locale)
    }

    static func loadTimingSummary(
        _ timing: ActiveLoadTiming?,
        hasTariff: Bool,
        currencyCode: String? = nil,
        locale: Locale = .current
    ) -> LoadTimingSummary {
        guard hasTariff else {
            return unavailableLoadTimingSummary(
                message: String(localized: "home.dashboard.loadTimingSummary.noRatePlan",
                                defaultValue: "No rate plan is set up", locale: locale),
                accessibilityLabel: String(
                    localized: "home.dashboard.loadTimingSummary.unavailableNoRatePlan",
                    defaultValue: "Smart Shift unavailable. No rate plan is set up", locale: locale),
                locale: locale)
        }
        guard let timing else {
            return unavailableLoadTimingSummary(
                message: String(localized: "home.dashboard.loadTimingSummary.noLiveSummary",
                                defaultValue: "No live summary is available", locale: locale),
                accessibilityLabel: String(
                    localized: "home.dashboard.loadTimingSummary.unavailableNoLiveSummary",
                    defaultValue: "Smart Shift unavailable. No live summary is available", locale: locale),
                locale: locale)
        }

        let title = tariffPeriodTitle(timing.periodName)
        let isUnobserved = timing.basis == "unobserved"
        let rateValue = isUnobserved ? timing.buyRate : timing.marginalCost
        let rate = currencyCode.map { loadRate(rateValue, code: $0, locale: locale) }
        let noBankYet = String(localized: "home.dashboard.noBankYet", defaultValue: "No bank yet", locale: locale)
        let balance = isUnobserved
            ? noBankYet
            : (timing.balanceKwh.map { liveLoadBalance($0, locale: locale) }
                ?? String(localized: "home.dashboard.loadTimingSummary.noBankData",
                          defaultValue: "No bank data", locale: locale))
        let spokenRate = currencyCode.map { loadRateAccessibilityLabel(rateValue, code: $0, locale: locale) }
        let spokenBalance = isUnobserved
            ? noBankYet
            : liveLoadBalanceAccessibilityLabel(timing.balanceKwh, locale: locale)
        let label: String
        if let spokenRate {
            label = String(localized: "home.dashboard.loadTimingSummary.accessibilityLabel",
                           defaultValue: "\(title), \(spokenRate), \(spokenBalance)", locale: locale)
        } else {
            label = String(localized: "home.dashboard.loadTimingSummary.accessibilityLabelNoRate",
                           defaultValue: "\(title), \(spokenBalance)", locale: locale)
        }
        let isBanked = !isUnobserved && (timing.balanceKwh ?? 0) > 0
        return LoadTimingSummary(title: title, rate: rate, balance: balance,
                                 message: nil, accessibilityLabel: label,
                                 isBanked: isBanked)
    }

    private static func unavailableLoadTimingSummary(message: String, accessibilityLabel: String,
                                                     locale: Locale) -> LoadTimingSummary {
        LoadTimingSummary(
            title: String(localized: "home.dashboard.loadTimingSummary.unavailableTitle",
                          defaultValue: "Smart Shift unavailable", locale: locale),
            rate: nil,
            balance: nil,
            message: message,
            accessibilityLabel: accessibilityLabel)
    }

    static func hasActiveTariff(label: String?) -> Bool {
        guard let label else { return false }
        let normalized = label.trimmingCharacters(in: .whitespacesAndNewlines)
        return !normalized.isEmpty && normalized.caseInsensitiveCompare("Unknown") != .orderedSame
    }

    /// The rate in cents, snapped away from float noise (0.485 * 100 = 48.499…) and pre-rounded
    /// (half away from zero, as the formatter this replaced did) to the precision it displays at:
    /// tenths under 10¢ (3.6¢ vs 4.4¢), whole cents from 10¢ up, decided on the tenths-rounded
    /// value so 9.96¢ reads "10¢", not "10.0¢". Internal so `+LoadRate` (its own file) can share it.
    static func loadRateCents(_ amountPerKwh: Double) -> (value: Double, usesTenths: Bool) {
        let cents = (amountPerKwh * 100 * 1_000_000).rounded() / 1_000_000
        let usesTenths = abs((cents * 10).rounded() / 10) < 10
        let value = usesTenths ? (cents * 10).rounded() / 10 : cents.rounded()
        return (value, usesTenths)
    }

    static func loadRateInCents(_ amountPerKwh: Double?, locale: Locale = .current) -> String {
        guard let amountPerKwh else {
            return String(localized: "home.dashboard.loadRateCentsUnavailable",
                          defaultValue: "Cost unavailable/kWh", locale: locale)
        }
        let cents = loadRateCents(amountPerKwh)
        if cents.usesTenths {
            return String(
                localized: "home.dashboard.loadRateCents.tenths",
                defaultValue: "\(cents.value, format: .number.precision(.fractionLength(0 ... 1)))¢/kWh",
                locale: locale)
        }
        return String(
            localized: "home.dashboard.loadRateCents.whole",
            defaultValue: "\(cents.value, format: .number.precision(.fractionLength(0)))¢/kWh",
            locale: locale)
    }
}
