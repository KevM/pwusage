import Foundation
import PWUsageCore

/// Fixed copy for Sync to Tesla, from the global constraints and docs/voice-and-terms.md.
enum TeslaSyncCopy {
    static var sendButton: String {
        String(localized: "bill.teslaSync.sendButton", defaultValue: "Sync to Tesla")
    }

    static var cancelButton: String {
        String(localized: "bill.teslaSync.cancelButton", defaultValue: "Cancel")
    }

    static var doneButton: String {
        String(localized: "bill.teslaSync.doneButton", defaultValue: "Done")
    }

    static var reconnectButton: String {
        String(localized: "bill.teslaSync.reconnectButton", defaultValue: "Reconnect Tesla")
    }

    static var postApplyPrompt: String {
        String(localized: "bill.teslaSync.postApplyPrompt", defaultValue: "Also update your Powerwall?")
    }

    static var notNowButton: String {
        String(localized: "bill.notNow", defaultValue: "Not now")
    }

    static var effect: String {
        String(
            localized: "bill.teslaSync.effect",
            defaultValue: """
            Your Powerwall will start scheduling against these prices. \
            You can change this in the Tesla app at any time.
            """)
    }

    static var publicPlans: String {
        String(
            localized: "bill.teslaSync.publicPlans",
            defaultValue: "These rates are estimated from public utility rates. Tesla will use them as shown.")
    }

    static var confirmed: String {
        String(localized: "bill.teslaSync.confirmed", defaultValue: "Tesla now has this plan.")
    }

    static var unconfirmed: String {
        String(
            localized: "bill.teslaSync.unconfirmed",
            defaultValue: "Sent to Tesla. It hasn't confirmed yet; PWUsage will check again.")
    }

    static var inFlight: String {
        String(localized: "bill.teslaSync.inFlight", defaultValue: "Already sending this plan to Tesla.")
    }

    static var notAllowed: String {
        String(
            localized: "bill.teslaSync.notAllowed",
            defaultValue: "Tesla didn't allow this account to change the Powerwall's rate plan. Nothing changed.")
    }

    static var reconnectNeeded: String {
        String(localized: "bill.teslaSync.reconnectNeeded", defaultValue: "Reconnect Tesla to sync this plan.")
    }

    static var couldNotReach: String {
        String(
            localized: "bill.teslaSync.couldNotReach",
            defaultValue: "Couldn't reach Tesla. Nothing changed on your Powerwall.")
    }

    static var conflict: String {
        String(
            localized: "bill.teslaSync.conflict",
            defaultValue: """
            Tesla or your rate plan changed since you reviewed it. \
            Review the plan again before syncing.
            """)
    }

    /// What the sending screen says while the request is open. The server writes first, then reads Tesla
    /// back for up to 20 seconds, so after the first few seconds the wait is Tesla confirming.
    static func sendingStatus(afterSeconds elapsed: Double) -> String {
        elapsed < 4
            ? String(localized: "bill.teslaSync.sending", defaultValue: "Sending your plan to Tesla…")
            : String(
                localized: "bill.teslaSync.waitingConfirmation",
                defaultValue: "Waiting for Tesla to confirm. This can take up to 20 seconds.")
    }

    /// The one line to show for a commit's outcome. `conflict` never shows (the model reloads the review).
    static func resultMessage(_ outcome: String, message: String?) -> String {
        switch outcome {
        case "confirmed": confirmed
        case "unconfirmed": unconfirmed
        case "rejected": rejectedMessage(message)
        case "not_allowed": notAllowed
        case "needs_reauth": message ?? reconnectNeeded
        case "in_flight": inFlight
        case "conflict": message ?? conflict
        default: message ?? couldNotReach
        }
    }

    /// Tesla's words are shown as given, without a doubled full stop.
    private static func rejectedMessage(_ message: String?) -> String {
        let reason = (message ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "."))
        guard !reason.isEmpty else {
            return String(
                localized: "bill.teslaSync.rejected",
                defaultValue: "Tesla didn't accept this plan. Nothing changed on your Powerwall.")
        }
        return String(
            localized: "bill.teslaSync.rejectedReason",
            defaultValue: "Tesla didn't accept this plan: \(reason). Nothing changed on your Powerwall.")
    }

    /// One rate Tesla will store differently, e.g. "Tesla will store Peak buy as $0.25 (raised ...)."
    static func adjustmentLine(_ adjustment: TeslaSyncAdjustmentDTO, currency: String) -> String {
        let period = adjustment.period.displayName
        let price = RateFormatting.formatRate(adjustment.stored, currency: currency)
        switch adjustment.reason {
        case "raised_to_sell":
            return String(
                localized: "bill.teslaSync.adjustment.raisedToSell",
                defaultValue: """
                Tesla will store \(period) buy as \(price) \
                (raised to match the \(price) export rate).
                """)
        default:
            if adjustment.side == "sell" {
                return String(
                    localized: "bill.teslaSync.adjustment.negativeExport",
                    defaultValue: """
                    Tesla will store \(period) export as \(price) \
                    (negative prices become zero).
                    """)
            }
            return String(
                localized: "bill.teslaSync.adjustment.negativeBuy",
                defaultValue: """
                Tesla will store \(period) buy as \(price) \
                (negative prices become zero).
                """)
        }
    }
}

/// When to offer Sync to Tesla right after the owner applies a rate plan change in PWUsage.
enum TeslaSyncPrompt {
    static func offers(afterApplying request: TariffSelectionRequest, timeline: SiteTariffsTimelineResponse) -> Bool {
        guard request.scope == .actual, timeline.teslaSync.syncAvailable else { return false }
        let timeZone = TimeZone(identifier: timeline.timezone) ?? .current
        let today = RatePlanTimelineFormatting.formatYMD(Date(), in: timeZone)
        guard request.effectiveFrom <= today else { return false }
        guard let end = request.effectiveTo else { return true }
        return today <= end
    }

    /// A sync Tesla hadn't confirmed when sent: pull once on open so the answer shows without a manual check.
    static func shouldPullOnOpen(_ timeline: SiteTariffsTimelineResponse) -> Bool {
        timeline.teslaSync.lastSync?.status == "unconfirmed"
    }
}
