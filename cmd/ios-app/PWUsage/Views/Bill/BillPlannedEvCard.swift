import PWUsageCore
import SwiftUI

/// Separate Bill Outlook callout for upcoming EV charging (per-charge totals only,
/// never added on top of the historical baseline bill projection).
struct BillPlannedEvCard: View {
    let summary: EvCalendarBillSummary

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Label("Planned EV Charging", systemImage: "ev.charger")
                    .font(.subheadline.weight(.semibold))
                Spacer(minLength: 8)
                Text(DashboardPresentation.currency(summary.totalEstimatedCost, code: summary.currencyCode))
                    .font(.subheadline.weight(.semibold))
                    .monospacedDigit()
            }
            Text(
                "\(summary.totalPlannedWallKwh.formatted(.number.precision(.fractionLength(0 ... 1)))) kWh "
                    + "over the next 10 days (\(impactSummary))"
            )
            .font(.caption)
            .foregroundStyle(.secondary)
            .monospacedDigit()
            Text("Shown separately from your baseline bill total so routine home charging is not counted twice.")
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SectionTheme.secondaryGroupedBackground, in: RoundedRectangle(cornerRadius: 16))
    }

    private var impactSummary: String {
        let cushion = summary.totalExportCushionKwh
        let grid = summary.totalGridKwh
        if cushion > 0.1, grid > 0.1 {
            let cushionText = cushion.formatted(.number.precision(.fractionLength(0 ... 1)))
            let gridText = grid.formatted(.number.precision(.fractionLength(0 ... 1)))
            return "\(cushionText) kWh export cushion · \(gridText) kWh from grid"
        }
        if cushion > 0.1 {
            return "covered by your solar export cushion"
        }
        return "priced at your off-peak grid rate"
    }
}
