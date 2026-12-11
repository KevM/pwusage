import SwiftUI

/// A car that has a calendar but no driving efficiency can't be planned from its trips, so the page falls
/// back to the on-device estimate and asks for the one thing that fixes it.
struct SmartShiftEfficiencyPrompt: View {
    static let text = "Set driving efficiency so Smart Shift can plan around your trips."
    static let buttonTitle = "Set Efficiency"

    let onOpenCarSettings: () -> Void

    var body: some View {
        LoadTimingCard {
            HStack(spacing: 12) {
                Text(Self.text).font(.subheadline).foregroundStyle(.secondary)
                Spacer(minLength: 8)
                Button(Self.buttonTitle, action: onOpenCarSettings)
                    .font(.subheadline.weight(.semibold))
                    .buttonStyle(.bordered)
                    .frame(minHeight: 44)
            }
        }
    }
}

/// A car with no calendar is invited to link one, below its start times.
struct SmartShiftCalendarInvitation: View {
    static let title = "Plan around your calendar"
    static let text = "Link a calendar to schedule EV charging automatically."
    static let buttonTitle = "Set Up"

    let onOpenCalendarSettings: () -> Void

    var body: some View {
        LoadTimingCard {
            HStack(spacing: 12) {
                Image(systemName: "calendar.badge.plus").font(.title3).foregroundStyle(Color.emphasis)
                VStack(alignment: .leading, spacing: 2) {
                    Text(Self.title).font(.subheadline.weight(.semibold))
                    Text(Self.text).font(.caption).foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                Button(Self.buttonTitle, action: onOpenCalendarSettings)
                    .buttonStyle(.bordered)
                    .frame(minHeight: 44)
            }
        }
    }
}
