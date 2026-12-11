import PWUsageCore
import SwiftUI

/// How full the car is and where it's charging to. The server's estimate when there is one, otherwise the
/// level the owner saved. The predicted level at plug-in belongs in the details sheet, not here.
struct SmartShiftBatteryLevel: Equatable {
    let percent: Double
    /// False when the owner entered the level and no estimate has replaced it, so "about" is dropped.
    let isEstimate: Bool
    let target: Double

    init?(profile: LoadProfile, plan: EvVehicleChargePlan?) {
        guard let settings = profile.carSettings else { return nil }
        if let plan {
            percent = Self.clamped(plan.estimatedSoc.socPct)
            isEstimate = plan.estimatedSoc.source != "manual"
        } else {
            percent = Self.clamped(settings.initialStateOfCharge)
            isEstimate = false
        }
        // The owner sets the target, so the saved one is right even when the plan is older than it.
        target = Self.clamped(settings.targetStateOfCharge)
    }

    /// This car's plan from the server's forecast, for its battery level. A current plan is used. One that has
    /// run out still carries the server's estimate of the level when that was computed (it is newer than the
    /// level saved on the job); a level the owner entered is the saved one, so it adds nothing. Current or not,
    /// a forecast made before the owner's latest edit of the level is never used (`predatingEdit` is that
    /// forecast's `generatedAt`).
    static func serverPlan(in forecast: EvCalendarForecast?, jobID: String, now: Date,
                           predatingEdit: String? = nil) -> EvVehicleChargePlan? {
        guard let forecast, let plan = forecast.vehicles.first(where: { $0.vehicleJobId == jobID }) else { return nil }
        if forecast.generatedAt == predatingEdit { return nil }
        if forecast.isCurrent(for: jobID, savedAt: forecast.generatedDate ?? now, now: now) { return plan }
        return plan.estimatedSoc.source == "manual" ? nil : plan
    }

    var title: String { "Battery now: \(isEstimate ? "about " : "")\(Int(percent.rounded()))%" }

    /// Compared as shown, so "80%" never sits above a line that says it still has to reach 80%.
    var targetLine: String {
        let level = Int(percent.rounded()), goal = Int(target.rounded())
        if level == goal { return "At your \(goal)% target" }
        return level > goal ? "Above your \(goal)% target" : "Charges to \(goal)%"
    }

    private static func clamped(_ value: Double) -> Double { min(max(value, 0), 100) }
}

struct SmartShiftBatteryCard: View {
    let level: SmartShiftBatteryLevel
    let onEdit: () -> Void

    var body: some View {
        LoadTimingCard {
            VStack(alignment: .leading, spacing: 10) {
                // At the largest text sizes the title would squeeze into a sliver beside the button.
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(level.title).font(.headline).lineLimit(1)
                        Spacer(minLength: 8)
                        editButton
                    }
                    VStack(alignment: .leading, spacing: 0) {
                        Text(level.title).font(.headline)
                        editButton
                    }
                }
                bar
                Text(level.targetLine).font(.subheadline).foregroundStyle(.secondary)
            }
        }
    }

    private var editButton: some View {
        Button("Edit", action: onEdit)
            .font(.subheadline.weight(.semibold))
            .frame(minWidth: 44, minHeight: 44)
            .accessibilityLabel("Edit battery level")
    }

    /// Battery is green. The target is a notch, so the bar reads without a legend.
    private var bar: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.secondary.opacity(0.2))
                Capsule().fill(Color.green).frame(width: proxy.size.width * level.percent / 100)
                Capsule().fill(.primary.opacity(0.55))
                    .frame(width: 2, height: 14)
                    .offset(x: max(0, proxy.size.width * level.target / 100 - 1))
            }
            .frame(height: 8)
            .frame(maxHeight: .infinity)
        }
        .frame(height: 14)
        .accessibilityHidden(true)
    }
}
