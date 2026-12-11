import SwiftUI

/// The times to compare, as quiet tiles with the suggested one outlined. They are picked in the details
/// sheet, so here they aren't buttons. One choice is one tile.
struct SmartShiftStartTimesSection: View {
    static let title = "Compare start times"

    let choices: [SmartShiftChoice]
    let suggested: SmartShiftChoiceID

    var body: some View {
        LoadTimingCard {
            VStack(alignment: .leading, spacing: 10) {
                Text(Self.title).font(.headline).accessibilityAddTraits(.isHeader)
                SmartShiftChoiceTiles(
                    choices: choices, selected: suggested, isInteractive: false, onSelect: { _ in })
            }
        }
    }
}
