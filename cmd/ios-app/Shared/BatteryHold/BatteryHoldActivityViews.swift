import SwiftUI
import WidgetKit

// Views of the battery hold Live Activity. They live in Shared so the app's
// tests can render them; the widget extension's ActivityConfiguration uses them.

/// The pwusage glyph, tinted by the surrounding foreground style.
struct BatteryHoldGlyph: View {
    let size: CGFloat

    var body: some View {
        Image(BatteryHoldActivityPresentation.glyphName)
            .renderingMode(.template)
            .resizable()
            .scaledToFit()
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

/// The drawn battery for a hold: the live charge, and the held reserve until the hold ends.
struct BatteryHoldGauge: View {
    let style: BatteryGaugeStyle
    let state: BatteryHoldActivityAttributes.ContentState
    let isStale: Bool

    var body: some View {
        BatteryGaugeView(style: style, charge: state.batteryPercent, holdLevel: state.targetReserve,
                         isStale: isStale, isFinal: state.isFinal)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(BatteryHoldActivityAccessibility.summary(state))
    }
}

enum BatteryHoldActivityAccessibility {
    static func summary(_ state: BatteryHoldActivityAttributes.ContentState) -> String {
        [String(localized: BatteryHoldActivityPresentation.headline(state)),
         BatteryHoldActivityPresentation.batteryText(state).map {
             String(localized: "shared.batteryHold.summaryBattery", defaultValue: "battery \($0)")
         }].compactMap(\.self)
            .joined(separator: ", ")
    }
}

struct BatteryHoldLockScreenView: View {
    let attributes: BatteryHoldActivityAttributes
    let state: BatteryHoldActivityAttributes.ContentState
    let isStale: Bool
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            // Text stays primary: the system can draw this card as translucent glass over
            // the wallpaper, where accent-colored text over the gauge fill loses contrast.
            HStack(spacing: 6) {
                BatteryHoldGlyph(size: 17)
                    .foregroundStyle(Color.emphasis)
                Text(attributes.siteName)
                    .foregroundStyle(.secondary)
            }
            .font(.footnote.weight(.semibold))
            .lineLimit(1)
            Text(BatteryHoldActivityPresentation.headline(state))
                .font(.title3.weight(.semibold))
                .foregroundStyle(.primary)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
            BatteryHoldActivitySummary(attributes: attributes, state: state, isStale: isStale)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        // The text sits inside the drawn outline (inset 8pt, 18pt trailing for the nub).
        .padding(EdgeInsets(top: 14, leading: 20, bottom: 14, trailing: 28))
        .background {
            BatteryGaugeView(style: .card, charge: state.batteryPercent, holdLevel: state.targetReserve,
                             isStale: isStale, isFinal: state.isFinal)
                .accessibilityHidden(true)
        }
        // Fixed sRGB values (secondarySystemBackground's) rather than the dynamic system
        // color, so the card stays solid instead of rendering as translucent glass.
        .activityBackgroundTint(colorScheme == .dark
            ? Color(.sRGB, red: 0.110, green: 0.110, blue: 0.118, opacity: 1)
            : Color(.sRGB, red: 0.949, green: 0.949, blue: 0.969, opacity: 1))
    }
}

/// The `.small` family, shown in CarPlay and the watch Smart Stack: "Battery Saver" and the
/// site, the headline, then a full-width battery with its charge. Without it the system reuses
/// the compact island views. Small heights run as low as 69.5pt (watch) and 78pt (CarPlay), so
/// the label line drops out when all three rows don't fit.
struct BatteryHoldSmallView: View {
    let attributes: BatteryHoldActivityAttributes
    let state: BatteryHoldActivityAttributes.ContentState
    let isStale: Bool

    var body: some View {
        ViewThatFits(in: .vertical) {
            rows(showingLabel: true)
            rows(showingLabel: false)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
    }

    private func rows(showingLabel: Bool) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            if showingLabel {
                HStack(spacing: 5) {
                    BatteryHoldGlyph(size: 13)
                        .foregroundStyle(Color.emphasis)
                    Text("Battery Saver")
                    Spacer(minLength: 4)
                    Text(attributes.siteName)
                        .foregroundStyle(.secondary)
                }
                .font(.caption.weight(.semibold))
                .lineLimit(1)
            }
            Text(BatteryHoldActivityPresentation.headline(state))
                .font(.headline)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
            HStack(spacing: 6) {
                BatteryHoldGauge(style: .bar, state: state, isStale: isStale)
                    .frame(height: 14)
                if let battery = BatteryHoldActivityPresentation.batteryText(state) {
                    Text(battery)
                        .font(.subheadline.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(isStale ? AnyShapeStyle(.secondary) : AnyShapeStyle(.primary))
                        .accessibilityHidden(true)
                }
            }
        }
    }
}

/// The expanded Dynamic Island's bottom region: the full-width battery, then the figures.
struct BatteryHoldExpandedBottom: View {
    let attributes: BatteryHoldActivityAttributes
    let state: BatteryHoldActivityAttributes.ContentState
    let isStale: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            BatteryHoldGauge(style: .bar, state: state, isStale: isStale)
                .frame(height: 22)
            BatteryHoldActivitySummary(attributes: attributes, state: state, isStale: isStale)
        }
    }
}

/// One line of figures (charge, home load, peak) and, only when needed, one status line.
struct BatteryHoldActivitySummary: View {
    let attributes: BatteryHoldActivityAttributes
    let state: BatteryHoldActivityAttributes.ContentState
    let isStale: Bool

    var body: some View {
        let status = BatteryHoldActivityPresentation.status(attributes, state, isStale: isStale, now: Date())
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 12) {
                if let battery = BatteryHoldActivityPresentation.batteryText(state) {
                    figure(battery, symbol: "bolt.fill", tint: isStale ? .secondary : .green)
                        .accessibilityLabel(String(localized: "shared.batteryHold.batteryAccessibility",
                                                   defaultValue: "Battery \(battery)"))
                }
                if let home = BatteryHoldActivityPresentation.homeLoadText(state) {
                    figure(home, symbol: "house.fill", tint: .secondary)
                        .accessibilityLabel(String(localized: "shared.batteryHold.homeUseAccessibility",
                                                   defaultValue: "Home use \(home)"))
                }
                if let peak = BatteryHoldActivityPresentation.peakText(state) {
                    Text(peak).foregroundStyle(.secondary)
                }
            }
            .font(.subheadline.weight(.medium))
            .monospacedDigit()
            if let status {
                HStack(spacing: 4) {
                    if status.isWarning { Image(systemName: "exclamationmark.triangle.fill") }
                    Text(status.text)
                }
                .font(.caption.weight(status.isWarning ? .semibold : .regular))
                .foregroundStyle(status.isWarning ? AnyShapeStyle(.orange) : AnyShapeStyle(.secondary))
            }
        }
        .lineLimit(1)
        .minimumScaleFactor(0.85)
    }

    private func figure(_ text: String, symbol: String, tint: Color) -> some View {
        HStack(spacing: 3) {
            Image(systemName: symbol).font(.caption).foregroundStyle(tint)
            Text(text)
        }
        .accessibilityElement(children: .ignore)
    }
}
