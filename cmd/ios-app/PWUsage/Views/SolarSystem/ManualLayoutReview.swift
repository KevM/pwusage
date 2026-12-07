import PWUsageCore
import SwiftUI

/// Entered and detected values side by side before saving. Differences are information only:
/// Save is always available, since the owner knows their roof better than the fit does.
struct ManualLayoutReview: View {
    let layout: ManualSolarLayout
    let detected: DetectedSolarLayout?
    let isSaving: Bool
    let onSave: () async -> Void

    private var flags: [ManualLayoutFlag] {
        ManualLayoutComparison.flags(manual: layout, detected: detected, on: .now)
    }

    var body: some View {
        List {
            Section("You entered") {
                LabeledContent("Total size", value: SolarSystemDetailsRows.kilowatts(layout.nameplateKw(on: .now)))
                ForEach(layout.systems) { system in
                    ForEach(system.faces) { face in entered(face) }
                }
            }
            if let detected, detected.status == .detected {
                Section("Found from your production") {
                    LabeledContent("Production implies", value: SolarSystemDetailsRows.kilowatts(
                        detected.planes.reduce(0) { $0 + $1.effectiveKw }))
                    ForEach(Array(detected.planes.enumerated()), id: \.offset) { _, plane in
                        LabeledContent(
                            SolarSystemDetailsRows.direction(plane.azimuth),
                            value: "\(Int(plane.tilt.rounded()))° tilt")
                    }
                }
            }
            differencesSection
        }
        .navigationTitle("Review")
        .inlineNavigationTitle()
        .safeAreaInset(edge: .bottom) { saveBar }
    }

    /// Save is a full-width button pinned to the bottom, so it is always in reach and easy to hit.
    private var saveBar: some View {
        ProminentActionButton(title: "Save", busyTitle: "Saving…", isBusy: isSaving) {
            Task { await onSave() }
        }
        .controlSize(.large)
        .padding(.horizontal)
        .padding(.vertical, 8)
        .background(.bar)
    }

    private func entered(_ face: ManualSolarFace) -> some View {
        let direction = face.azimuthDegrees.map(SolarSystemDetailsRows.direction)
            ?? String(localized: "solar.system.manualReview.directionFound", defaultValue: "Direction found")
        return LabeledContent(
            "\(face.panelCount) × \(Int(face.panelWatts.rounded())) W", value: direction)
    }

    @ViewBuilder private var differencesSection: some View {
        Section {
            if flags.isEmpty {
                Text("What you entered matches what was found.")
            } else {
                ForEach(Array(flags.enumerated()), id: \.offset) { _, flag in Text(Self.message(for: flag)) }
            }
        } header: {
            Text("Differences")
        } footer: {
            if !flags.isEmpty { Text("You can still save. These only point at what might be worth a second look.") }
        }
    }

    static func message(for flag: ManualLayoutFlag) -> String {
        switch flag {
        case let .azimuthOutsideDetectedRange(_, entered, found):
            return String(
                localized: "solar.system.manualReview.azimuthOutside",
                defaultValue: """
                A face points \(Int(entered.rounded()), format: .number.grouping(.never))°, \
                more than 5° from the \(Int(found.rounded()), format: .number.grouping(.never))° found.
                """)
        case let .tiltOutsideDetectedRange(_, entered, found):
            return String(
                localized: "solar.system.manualReview.tiltOutside",
                defaultValue: """
                A face is tilted \(Int(entered.rounded()), format: .number.grouping(.never))°, \
                more than 5° from the \(Int(found.rounded()), format: .number.grouping(.never))° found.
                """)
        case let .directionCountDiffers(entered, found):
            return directionCountMessage(entered: entered, found: found)
        case let .capacityOutsideBand(fitted, nameplate):
            return String(
                localized: "solar.system.manualReview.capacityOutsideBand",
                defaultValue: """
                Your production implies about \(SolarSystemDetailsRows.kilowatts(fitted)) \
                from panels rated \(SolarSystemDetailsRows.kilowatts(nameplate)). \
                A healthy system usually makes 60–90%.
                """)
        }
    }

    private static func directionCountMessage(entered: Int, found: Int) -> String {
        switch (entered == 1, found == 1) {
        case (true, true):
            return String(localized: "solar.system.manualReview.directionCount.oneWas",
                          defaultValue: """
                          You entered \(entered, format: .number.grouping(.never)) direction; \
                          \(found, format: .number.grouping(.never)) was found.
                          """)
        case (true, false):
            return String(localized: "solar.system.manualReview.directionCount.oneWere",
                          defaultValue: """
                          You entered \(entered, format: .number.grouping(.never)) direction; \
                          \(found, format: .number.grouping(.never)) were found.
                          """)
        case (false, true):
            return String(localized: "solar.system.manualReview.directionCount.manyWas",
                          defaultValue: """
                          You entered \(entered, format: .number.grouping(.never)) directions; \
                          \(found, format: .number.grouping(.never)) was found.
                          """)
        case (false, false):
            return String(localized: "solar.system.manualReview.directionCount.manyWere",
                          defaultValue: """
                          You entered \(entered, format: .number.grouping(.never)) directions; \
                          \(found, format: .number.grouping(.never)) were found.
                          """)
        }
    }
}
