import PWUsageCore
import SwiftUI

/// The one thing above the answer that needs attention, if anything. At most one shows, in this order.
enum SmartShiftNotice: Equatable {
    /// Saved data is out of date, or the plan couldn't be refreshed.
    case outOfDate
    /// What's wrong with a calendar, with a button to its settings.
    case calendarProblem(String)
    case detectedCharge(EvDetectedChargePrompt)

    static func first(isOutOfDate: Bool, calendarProblem: String?, detected: EvDetectedChargePrompt?) -> Self? {
        if isOutOfDate { return .outOfDate }
        if let calendarProblem { return .calendarProblem(calendarProblem) }
        if let detected { return .detectedCharge(detected) }
        return nil
    }

    /// A car's plan couldn't be refreshed: the request failed, or a later refresh did after one loaded.
    static func isOutOfDate(state: EvForecastState, refreshFailed: Bool) -> Bool {
        switch state {
        case .failed: true
        case .loaded: refreshFailed
        case .waiting, .unsupported: false
        }
    }

    static let outOfDateText = "This may be out of date. We couldn't refresh it just now."
    static let settingsTitle = "Settings"

    static func detectedChargeCopy(_ prompt: EvDetectedChargePrompt) -> SmartShiftDetectedChargeCopy {
        func percent(_ value: Double) -> String { "about \(Int(value.rounded()))%" }
        if prompt.candidates.count > 1 {
            return SmartShiftDetectedChargeCopy(
                title: "Which car did you just charge?",
                choices: prompt.candidates.map {
                    .init(label: "\($0.vehicleName), \(percent($0.estimatedSocPct))", candidate: $0)
                },
                dismissLabel: "Neither")
        }
        let candidate = prompt.candidates.first ?? EvDetectedChargeCandidate(
            vehicleJobId: prompt.vehicleJobId, vehicleName: prompt.vehicleName,
            estimatedSocPct: prompt.estimatedSocPct)
        return SmartShiftDetectedChargeCopy(
            title: "Did you just charge your \(candidate.vehicleName)?",
            choices: [.init(label: "Yes, \(percent(candidate.estimatedSocPct))", candidate: candidate)],
            dismissLabel: "No")
    }
}

/// The detected-charge question and its answers. One car asks "Did you just charge your Ioniq 5?"; more
/// than one asks which.
struct SmartShiftDetectedChargeCopy: Equatable {
    struct Choice: Equatable {
        let label: String
        let candidate: EvDetectedChargeCandidate
    }

    let title: String
    let choices: [Choice]
    let dismissLabel: String
}

struct SmartShiftNoticeView: View {
    let notice: SmartShiftNotice
    var onOpenCalendarSettings: () -> Void = {}
    var onConfirmCharge: (EvDetectedChargeCandidate, EvDetectedChargePrompt) -> Void = { _, _ in }
    var onDismissCharge: (EvDetectedChargePrompt) -> Void = { _ in }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            switch notice {
            case .outOfDate:
                Label(SmartShiftNotice.outOfDateText, systemImage: "clock.badge.exclamationmark")
                    .font(.subheadline)
            case let .calendarProblem(text):
                // The words sit beside the button only when they fit on a line with it; a longer sentence, at
                // any text size, puts the button under it instead of squeezing the words into a sliver.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 10) {
                        Label(text, systemImage: "exclamationmark.triangle.fill").font(.subheadline)
                        Spacer(minLength: 4)
                        settingsButton
                    }
                    VStack(alignment: .leading, spacing: 8) {
                        Label(text, systemImage: "exclamationmark.triangle.fill").font(.subheadline)
                        settingsButton
                    }
                }
            case let .detectedCharge(prompt):
                detectedCharge(prompt)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 14))
    }

    private var settingsButton: some View {
        Button(SmartShiftNotice.settingsTitle, action: onOpenCalendarSettings)
            .font(.subheadline.weight(.semibold))
            .buttonStyle(.bordered)
            .frame(minHeight: 44)
    }

    private func detectedCharge(_ prompt: EvDetectedChargePrompt) -> some View {
        let copy = SmartShiftNotice.detectedChargeCopy(prompt)
        return VStack(alignment: .leading, spacing: 10) {
            Label(copy.title, systemImage: "bolt.car.fill").font(.subheadline.weight(.semibold))
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { detectedButtons(copy, prompt) }
                VStack(alignment: .leading, spacing: 8) { detectedButtons(copy, prompt) }
            }
        }
    }

    @ViewBuilder private func detectedButtons(
        _ copy: SmartShiftDetectedChargeCopy, _ prompt: EvDetectedChargePrompt
    ) -> some View {
        ForEach(copy.choices, id: \.candidate.vehicleJobId) { choice in
            Button(choice.label) { onConfirmCharge(choice.candidate, prompt) }
                .emphasisProminentButton()
                .frame(minHeight: 44)
        }
        Button(copy.dismissLabel) { onDismissCharge(prompt) }
            .buttonStyle(.bordered)
            .frame(minHeight: 44)
    }
}
