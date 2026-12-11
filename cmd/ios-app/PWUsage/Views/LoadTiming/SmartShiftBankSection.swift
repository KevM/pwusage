import SwiftUI
import UIKit

/// The on-device estimate's choice tiles, the "Distance to net zero" chart and the panel that explains a
/// tapped bar. It owns the tile selection and the chart's tap, return animation, haptics and VoiceOver
/// announcements.
struct SmartShiftBankSection: View {
    let verdict: SmartShiftVerdict
    var isSelected = true
    /// Nil leaves out the ways into the details, for a section that already lives in them.
    var onOpenDetails: ((SmartShiftChoiceID) -> Void)?
    /// The choice to open on, when the person already picked one elsewhere.
    var initialChoice: SmartShiftChoiceID?
    /// Told whenever the shown choice changes, so the owner can reopen on it.
    var onChoiceChange: ((SmartShiftChoiceID) -> Void)?

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var selection: SmartShiftSelection
    @State private var landingCount = 0
    @State private var isPopping = false
    @State private var tappedBarKey: String?

    init(verdict: SmartShiftVerdict, isSelected: Bool = true, initialChoice: SmartShiftChoiceID? = nil,
         onChoiceChange: ((SmartShiftChoiceID) -> Void)? = nil,
         onOpenDetails: ((SmartShiftChoiceID) -> Void)? = nil) {
        self.verdict = verdict
        self.isSelected = isSelected
        self.initialChoice = initialChoice
        self.onChoiceChange = onChoiceChange
        self.onOpenDetails = onOpenDetails
        _selection = State(initialValue: SmartShiftSelection(choices: verdict.choices, initial: initialChoice))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            choiceTiles
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(verdict.chartTitle).font(.headline)
                    if let onOpenDetails {
                        Button { onOpenDetails(selection.selected) } label: {
                            Image(systemName: "info.circle").foregroundStyle(Color.emphasis)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(SmartShiftPresentation.detailsTitle)
                    }
                }
                Text(verdict.chartSubtitle).font(.caption).foregroundStyle(.secondary)
            }
            bankChart
            barPanel
        }
        .onChange(of: verdict) { _, updated in selection.reconcile(with: updated.choices) }
        .onChange(of: selection.selected) { _, choice in onChoiceChange?(choice) }
        .onChange(of: isSelected) { _, active in
            if active {
                selection = SmartShiftSelection(choices: verdict.choices, initial: initialChoice)
                tappedBarKey = nil
            }
        }
        .sensoryFeedback(.impact(weight: .light), trigger: landingCount)
    }

    @ViewBuilder private var choiceTiles: some View {
        if reduceMotion {
            SmartShiftChoiceTiles(choices: verdict.choices, selected: selection.selected,
                                  isPopping: isPopping, onSelect: select)
                .id(selection.selected).transition(.opacity)
        } else {
            SmartShiftChoiceTiles(choices: verdict.choices, selected: selection.selected,
                                  isPopping: isPopping, onSelect: select)
        }
    }

    @ViewBuilder private var bankChart: some View {
        if reduceMotion {
            chart.id(selection.selected).transition(.opacity)
        } else {
            chart
        }
    }

    private var chart: some View {
        SmartShiftBankChart(bars: verdict.rateBars, slot: verdict.slot, selection: selection.selected,
                            marks: selection.marks, isSlotHeld: selection.isReturning, isPopping: isPopping,
                            onTapSlot: returnToSuggested, tappedBarKey: tappedBarKey, onTapBar: tapBar)
    }

    /// What a tapped bar means for the selected time, above the way into the full arithmetic.
    private var barPanel: some View {
        let tapped = verdict.rateBars.first { $0.periodKey == tappedBarKey }
        return VStack(alignment: .leading, spacing: 6) {
            Text(tapped?.state(for: selection.selected).explanation ?? SmartShiftPresentation.barHint)
                .font(.footnote)
                .foregroundStyle(tapped == nil ? .secondary : .primary)
                .fixedSize(horizontal: false, vertical: true)
            if let onOpenDetails {
                Button { onOpenDetails(selection.selected) } label: {
                    HStack(spacing: 4) {
                        Text(SmartShiftPresentation.detailsTitle)
                        Image(systemName: "chevron.right").font(.caption2.weight(.semibold))
                    }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Color.emphasis)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
    }

    private func tapBar(_ key: String) {
        withAnimation(reduceMotion ? nil : .snappy) { tappedBarKey = tappedBarKey == key ? nil : key }
    }

    private func select(_ id: SmartShiftChoiceID) {
        withAnimation(reduceMotion ? .easeInOut(duration: 0.25) : .smooth(duration: 0.6)) { selection.select(id) }
    }

    private func returnToSuggested() {
        if reduceMotion {
            withAnimation(.easeInOut(duration: 0.25)) {
                selection.beginReturn()
                selection.landReturn()
            }
            announceLanding()
            return
        }
        withAnimation(.timingCurve(0.6, 0.02, 0.8, 0.25, duration: 1.15)) {
            selection.beginReturn()
        } completion: {
            guard selection.isReturning else { return }
            withAnimation(.spring) { selection.landReturn(); landingCount += 1 }
            pop()
            announceLanding()
        }
    }

    private func pop() {
        withAnimation(.spring(duration: 0.18)) { isPopping = true } completion: {
            withAnimation(.spring(duration: 0.25)) { isPopping = false }
        }
    }

    private func announceLanding() {
        let choice = verdict.choices.first { $0.id == selection.selected }?.label ?? ""
        let totals = verdict.rateBars.map { "\($0.name), \($0.state(for: selection.selected).total)" }
            .joined(separator: ". ")
        UIAccessibility.post(notification: .announcement, argument: "\(choice). \(totals)")
    }
}
