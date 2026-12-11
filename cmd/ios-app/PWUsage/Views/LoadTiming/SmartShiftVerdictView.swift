import SwiftUI

struct SmartShiftVerdictView: View {
    let verdict: SmartShiftVerdict
    var isSelected = true
    var onOpenDetails: (SmartShiftChoiceID) -> Void = { _ in }
    var onOpenSolarSettings: () -> Void = {}
    var onHeroFrameChange: (CGRect) -> Void = { _ in }

    init(verdict: SmartShiftVerdict, isSelected: Bool = true,
         onOpenDetails: @escaping (SmartShiftChoiceID) -> Void = { _ in },
         onOpenSolarSettings: @escaping () -> Void = {},
         onHeroFrameChange: @escaping (CGRect) -> Void = { _ in }) {
        self.onHeroFrameChange = onHeroFrameChange
        self.verdict = verdict
        self.isSelected = isSelected
        self.onOpenDetails = onOpenDetails
        self.onOpenSolarSettings = onOpenSolarSettings
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 12) {
                Text(verdict.title).font(.title3.weight(.bold)).accessibilityAddTraits(.isHeader)
                Text(verdict.subtitle).font(.subheadline.weight(.semibold)).foregroundStyle(Color.emphasis)
            }
            .onGeometryChange(for: CGRect.self) {
                $0.frame(in: .named(LoadTimingView.scrollContentSpace))
            } action: {
                onHeroFrameChange($0)
            }
            SmartShiftBankSection(verdict: verdict, isSelected: isSelected, onOpenDetails: onOpenDetails)
            ForEach(Array(verdict.notes.enumerated()), id: \.offset) { _, note in
                SmartShiftForecastNoteView(note: note, onOpenSolarSettings: onOpenSolarSettings)
            }
        }
    }
}
