import PWUsageCore
import SwiftUI

struct TodayEnergySingleMetricContent: View {
    let snapshot: TodayEnergySnapshot?
    let date: Date
    let metric: TodayEnergyMetric

    var body: some View {
        let availability = snapshot?.availability(at: date) ?? .missing
        VStack(spacing: 5) {
            HStack(spacing: 4) {
                Text("Today").font(.footnote.weight(.bold)).lineLimit(1)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                if let snapshot, availability != .missing,
                   let source = snapshot.energy.energyDataThrough {
                    let stale = availability == .stale
                    Label(stale
                        ? String(localized: "shared.todayEnergy.stale", defaultValue: "Stale")
                        : time(source, timezone: snapshot.timezone),
                        systemImage: stale ? "clock.badge.exclamationmark" : "clock")
                        .font(.system(size: 9)).foregroundStyle(.white.opacity(stale ? 1 : secondaryOpacity))
                        .lineLimit(1).minimumScaleFactor(0.8)
                        .accessibilityLabel(stale
                            ? String(localized: "shared.todayEnergy.updatedStale",
                                     defaultValue: "Stale. Updated \(time(source, timezone: snapshot.timezone))")
                            : String(localized: "shared.todayEnergy.updated",
                                     defaultValue: "Updated \(time(source, timezone: snapshot.timezone))"))
                }
            }
            if let tile = selectedTile(availability: availability) {
                tile
            } else {
                let identity = TodayEnergyPresentation.tiles(homeKwh: 0, solarKwh: 0, gridNetKwh: 0, batteryNetKwh: 0,
                                                             compact: true, showsStateOfCharge: true)[metric.index]
                MetricTile(title: identity.title, value: "—", symbol: identity.symbol, tint: identity.tint,
                           compact: true, prominentValue: true,
                           spokenRole: String(localized: "shared.todayEnergy.energyUnavailable",
                                              defaultValue: "Energy unavailable. Open pwusage to refresh."),
                           surface: .onFill)
            }
            if availability == .missing {
                Text("Open pwusage").font(.caption2).foregroundStyle(.white.opacity(secondaryOpacity))
            } else if let snapshot {
                HStack(spacing: 4) {
                    Text(snapshot.siteName).lineLimit(1).truncationMode(.tail)
                    if !snapshot.energy.todayComplete {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .accessibilityLabel("Some energy intervals are missing")
                    }
                }.font(.caption2).foregroundStyle(.white.opacity(secondaryOpacity))
            }
        }
        .foregroundStyle(.white)
        .dynamicTypeSize(.xSmall ... .xLarge)
    }

    /// Secondary text on the metric fill: white, slightly receded, still readable on the deep end.
    private let secondaryOpacity = 0.8

    private func selectedTile(availability: TodayEnergySnapshot.Availability) -> MetricTile? {
        guard var tile = TodayEnergyPresentation.tile(for: metric, snapshot: snapshot, at: date,
                                                      availability: availability) else { return nil }
        tile.prominentValue = true
        tile.surface = .onFill
        return tile
    }

    private func time(_ date: Date, timezone: String) -> String {
        let formatter = DateFormatter()
        formatter.timeZone = TimeZone(identifier: timezone)
        formatter.dateFormat = "h:mm a"
        return formatter.string(from: date)
    }
}
