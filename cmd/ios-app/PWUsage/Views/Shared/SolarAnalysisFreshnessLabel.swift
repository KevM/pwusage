import SwiftUI

struct SolarAnalysisFreshnessLabel: View {
    let computedAt: Date

    var body: some View {
        Text("Calculated \(computedAt.formatted(date: .abbreviated, time: .shortened))")
            .font(.caption2)
            .foregroundStyle(.secondary)
    }
}
