import PWUsageCore
import SwiftUI

enum TodayEnergyPresentation {
    static func energy(_ kWh: Double) -> String {
        String(localized: "shared.todayEnergy.energyValue",
               defaultValue: "\(kWh, format: .number.precision(.fractionLength(1))) kWh")
    }

    static func signedEnergy(_ kWh: Double) -> String {
        let direction = kWh > 0 ? "↓ " : (kWh < 0 ? "↑ " : "")
        return direction + energy(abs(kWh))
    }

    static func money(_ amount: Double, currency: String, locale: Locale = .current) -> String {
        (amount == 0 ? 0 : amount).formatted(.currency(code: currency).locale(locale))
    }

    static func todayCostDetail(_ cost: TodayEnergyCost, locale: Locale = .current) -> String {
        let importCharges = money(cost.importCharges, currency: cost.currency, locale: locale)
        let exportCredits = money(cost.exportCredits, currency: cost.currency, locale: locale)
        return String(localized: "shared.todayEnergy.todayCostDetail",
                      defaultValue: "Import \(importCharges) · Export \(exportCredits)",
                      locale: locale)
    }

    static func todayCostAccessibilityDetail(_ cost: TodayEnergyCost, locale: Locale = .current) -> String {
        let charges = money(cost.importCharges, currency: cost.currency, locale: locale)
        let credits = money(cost.exportCredits, currency: cost.currency, locale: locale)
        return String(localized: "shared.todayEnergy.todayCostAccessibilityDetail",
                      defaultValue: "Import charges \(charges). Export credits \(credits). Netted by rate period.",
                      locale: locale)
    }

    static func tile(for metric: TodayEnergyMetric, snapshot: TodayEnergySnapshot?, at date: Date,
                     availability: TodayEnergySnapshot.Availability? = nil) -> MetricTile? {
        guard let snapshot, (availability ?? snapshot.availability(at: date)) != .missing else { return nil }
        return widgetTiles(snapshot: snapshot, at: date, compact: true)[metric.index]
    }

    /// The four widget tiles for a snapshot, each carrying its day sparkline when the snapshot has one.
    static func widgetTiles(snapshot: TodayEnergySnapshot, at date: Date, compact: Bool) -> [MetricTile] {
        applying(snapshot.sparklines, to: tiles(
            homeKwh: snapshot.energy.homeKwh, solarKwh: snapshot.energy.solarKwh,
            gridNetKwh: snapshot.energy.gridNetKwh, batteryNetKwh: snapshot.energy.batteryNetKwh,
            compact: compact, showsStateOfCharge: true, stateOfCharge: snapshot.stateOfCharge(at: date)))
    }

    /// Same charge bands as the app's battery glyph. Unknown has no filled segments.
    static func batterySymbol(_ charge: Double?) -> String {
        guard let charge else { return "battery.0percent" }
        switch Int(charge.rounded()) {
        case ..<13: return "battery.0percent"
        case 13 ..< 38: return "battery.25percent"
        case 38 ..< 63: return "battery.50percent"
        case 63 ..< 88: return "battery.75percent"
        default: return "battery.100percent"
        }
    }

    static func tiles(homeKwh: Double, solarKwh: Double, gridNetKwh: Double, batteryNetKwh: Double,
                      compact: Bool = false, showsStateOfCharge: Bool = false,
                      stateOfCharge: Double? = nil) -> [MetricTile] {
        let chargeDescription = showsStateOfCharge
            ? (stateOfCharge.map { charge in
                let percent = Int(charge.rounded())
                return String(localized: "shared.todayEnergy.batteryCharge",
                              defaultValue: "Battery charge \(percent, format: .number) percent")
            } ?? String(localized: "shared.todayEnergy.batteryChargeUnknown",
                        defaultValue: "Battery charge unknown"))
            : nil
        return [
            MetricTile(title: String(localized: "shared.todayEnergy.tile.home", defaultValue: "Home"),
                       value: energy(homeKwh), symbol: "house.fill",
                       tint: TodayEnergyMetric.home.tint, compact: compact),
            MetricTile(title: String(localized: "shared.todayEnergy.tile.solar", defaultValue: "Solar"),
                       value: energy(solarKwh), symbol: "sun.max.fill",
                       tint: TodayEnergyMetric.solar.tint, compact: compact),
            MetricTile(title: String(localized: "shared.todayEnergy.tile.grid", defaultValue: "Grid"),
                       value: signedEnergy(gridNetKwh),
                       detail: gridNetKwh > 0
                           ? String(localized: "shared.todayEnergy.tile.netImport", defaultValue: "Net import")
                           : (gridNetKwh < 0
                               ? String(localized: "shared.todayEnergy.tile.netExport", defaultValue: "Net export")
                               : String(localized: "shared.todayEnergy.tile.even", defaultValue: "Even")),
                       symbol: "powerplug", tint: TodayEnergyMetric.grid.tint, compact: compact),
            MetricTile(title: String(localized: "shared.todayEnergy.tile.battery", defaultValue: "Battery"),
                       value: signedEnergy(batteryNetKwh),
                       detail: batteryNetKwh > 0
                           ? String(localized: "shared.todayEnergy.tile.netDischarge", defaultValue: "Net discharge")
                           : (batteryNetKwh < 0
                               ? String(localized: "shared.todayEnergy.tile.netCharge", defaultValue: "Net charge")
                               : String(localized: "shared.todayEnergy.tile.even", defaultValue: "Even")),
                       symbol: showsStateOfCharge ? batterySymbol(stateOfCharge) : "battery.100percent",
                       tint: TodayEnergyMetric.battery.tint, compact: compact,
                       symbolPrefix: showsStateOfCharge ? stateOfCharge.map {
                           String(localized: "shared.todayEnergy.batteryPercent",
                                  defaultValue: "\(Int($0.rounded()), format: .number.precision(.fractionLength(0)))%")
                       } : nil,
                       spokenRole: chargeDescription)
        ]
    }

    static func applying(_ sparklines: PowerSparklines, to tiles: [MetricTile]) -> [MetricTile] {
        let series = [sparklines.home, sparklines.solar, sparklines.grid, sparklines.battery]
        return zip(tiles, series).map { tile, sparkline in
            var copy = tile
            copy.sparkline = sparkline
            return copy
        }
    }
}

/// Widget layout over the same tiles the dashboard uses; kept renderable without WidgetKit storage.
struct TodayEnergyWidgetContent: View {
    let snapshot: TodayEnergySnapshot?
    let date: Date
    var compact = false

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 6 : 12) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(compact ? "Today" : "Today so far").font((compact ? Font.footnote : .title3).weight(.bold))
                    .lineLimit(1).layoutPriority(1)
                    .accessibilityAddTraits(.isHeader)
                if compact, let snapshot, snapshot.availability(at: date) != .missing {
                    compactUpdate(snapshot)
                        .font(.caption2).lineLimit(1).minimumScaleFactor(0.8).layoutPriority(1)
                    if !snapshot.energy.todayComplete {
                        Image(systemName: "exclamationmark.triangle")
                            .font(.caption2).foregroundStyle(.orange)
                            .accessibilityLabel("Some energy intervals are missing")
                    }
                }
                Spacer(minLength: 0)
                if let snapshot {
                    Text(snapshot.siteName).font(.caption2).foregroundStyle(.secondary)
                        .lineLimit(1).truncationMode(.tail)
                }
            }
            if let snapshot, snapshot.availability(at: date) != .missing {
                let tiles = TodayEnergyPresentation.widgetTiles(snapshot: snapshot, at: date, compact: compact)
                    .map { original in
                        var tile = original
                        tile.reducedPadding = !compact
                        tile.showsDetail = compact
                        return tile
                    }
                if compact {
                    VStack(spacing: 6) {
                        HStack(spacing: 6) { tiles[0]; tiles[1] }
                            .frame(maxHeight: .infinity)
                        HStack(spacing: 6) { tiles[2]; tiles[3] }
                            .frame(maxHeight: .infinity)
                    }
                    .frame(maxHeight: .infinity)
                } else {
                    LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)],
                              spacing: 10) {
                        ForEach(tiles.indices, id: \.self) { tiles[$0] }
                    }
                    todayCost(snapshot)
                    Spacer(minLength: 0)
                    HStack(spacing: 6) {
                        compactUpdate(snapshot)
                        Spacer(minLength: 0)
                        if !snapshot.energy.todayComplete {
                            Label("Partial data", systemImage: "exclamationmark.triangle")
                                .foregroundStyle(.orange)
                                .accessibilityLabel("Some energy intervals are missing")
                        }
                    }
                    .font(.caption2).lineLimit(1).minimumScaleFactor(0.8)
                }
            } else {
                Spacer(minLength: 0)
                Label("No energy data yet", systemImage: "chart.bar").font(.subheadline.weight(.semibold))
                Text("Open pwusage to refresh your selected site.").font(.caption).foregroundStyle(.secondary)
                Spacer(minLength: 0)
            }
        }
        // The medium widget has fixed height; bound text growth while preserving VoiceOver details.
        .dynamicTypeSize(.xSmall ... (compact ? .xLarge : .accessibility5))
    }

    private func todayCost(_ snapshot: TodayEnergySnapshot) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text("Today's Cost").font(.subheadline.weight(.semibold))
                    .lineLimit(1)
                Spacer(minLength: 0)
                if let cost = snapshot.todayCost, cost.isValid {
                    let netCost = TodayEnergyPresentation.money(cost.netCost, currency: cost.currency)
                    Text(netCost)
                        .font(.title2.weight(.bold)).monospacedDigit()
                        .lineLimit(1).minimumScaleFactor(0.6)
                        .accessibilityLabel(String(localized: "shared.todayEnergy.estimatedNetCost",
                                                   defaultValue: "Estimated net cost \(netCost)"))
                } else {
                    Text("—").font(.title2.weight(.bold))
                        .accessibilityLabel("Cost unavailable")
                }
            }
            if let cost = snapshot.todayCost, cost.isValid {
                Text(TodayEnergyPresentation.todayCostDetail(cost))
                    .font(.caption).foregroundStyle(.secondary).monospacedDigit()
                    .lineLimit(1).minimumScaleFactor(0.65)
                    .accessibilityLabel(TodayEnergyPresentation.todayCostAccessibilityDetail(cost))
            }
            Text("Estimated").font(.caption2).foregroundStyle(.secondary)
        }
        .padding(12)
        .background(Color(uiColor: .tertiarySystemGroupedBackground),
                    in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private func compactUpdate(_ snapshot: TodayEnergySnapshot) -> some View {
        if let source = snapshot.energy.energyDataThrough {
            let stale = snapshot.availability(at: date) == .stale
            let time = updatedTime(source, timezone: snapshot.timezone, includesTimezone: false)
            let zonedTime = updatedTime(source, timezone: snapshot.timezone)
            Label(stale ? String(localized: "shared.todayEnergy.staleTime", defaultValue: "Stale · \(time)") : time,
                  systemImage: stale ? "clock.badge.exclamationmark" : "clock")
                .foregroundStyle(stale ? .orange : .secondary)
                .accessibilityLabel(stale
                    ? String(localized: "shared.todayEnergy.updatedStale", defaultValue: "Stale. Updated \(zonedTime)")
                    : String(localized: "shared.todayEnergy.updated", defaultValue: "Updated \(zonedTime)"))
        }
    }

    private func updatedTime(_ date: Date, timezone: String, includesTimezone: Bool = true) -> String {
        let formatter = DateFormatter()
        formatter.timeZone = TimeZone(identifier: timezone)
        formatter.dateFormat = includesTimezone ? "h:mm a z" : "h:mm a"
        return formatter.string(from: date)
    }
}
