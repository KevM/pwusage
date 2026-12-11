import SwiftUI

/// The first thing on the page: when to start, what that saves and one line why. Nothing else.
struct SmartShiftAnswerCard: View {
    static let remindTitle = "Remind me before charging"

    let answer: SmartShiftAnswer
    /// Shown until the owner answers the notification permission prompt.
    var onRemind: (() -> Void)?

    var body: some View {
        LoadTimingCard {
            VStack(alignment: .leading, spacing: 6) {
                Text(answer.headline)
                    .font(.title2.weight(.bold))
                    .accessibilityAddTraits(.isHeader)
                if let savings = answer.savings {
                    Text(savings).font(.headline).foregroundStyle(Color.emphasis)
                }
                if let detail = answer.detail {
                    Text(detail).font(.subheadline).foregroundStyle(.secondary)
                }
                if let nextCharge = answer.nextCharge {
                    Text(nextCharge).font(.footnote).foregroundStyle(.secondary).padding(.top, 2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            if let onRemind {
                Button(action: onRemind) {
                    Label(Self.remindTitle, systemImage: "bell.badge")
                        .font(.subheadline)
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.bordered)
                .buttonBorderShape(.roundedRectangle(radius: 12))
            }
        }
    }
}
