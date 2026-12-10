import Foundation
import PWUsageCore

/// Turns forecast state into what the Smart Shift card can show.
///
/// The card always has the forecast-free comparison, so anything short of a
/// usable forecast becomes a one-sentence note reusing this file's explanations.
enum LoadTimingForecastPresentation {
    /// Deliberately does not reuse the stale fallback: the forecast is present,
    /// and its age is unverifiable rather than too old. The batch is stamped with
    /// this device's own clock at fetch time (`SolarForecastStore.swift:503`), so
    /// a future-dated stamp means the clock has since moved backwards, not that
    /// the server sent the wrong time. Point at the clock, which the user can fix,
    /// the same way `contextInvalid` does for `asOf`.
    static var futureDatedForecastNote: String {
        String(localized: "smartShift.forecast.futureDatedNote",
               defaultValue: """
               This solar forecast is timestamped later than this device's clock, so its age cannot \
               be checked and it is not being used for now. Check this device's date and time, \
               then pull down to refresh.
               """)
    }

    /// Matches `SolarForecast.recommendationFreshness`. Data older than this
    /// may be shown as stale, but must not produce a new recommendation.
    static let maximumForecastAge: TimeInterval = 6 * 60 * 60

    /// `nil` for reasons the device's own request bookkeeping explains better.
    private static func resultDetail(_ reason: LoadTimingForecastEstimator.UnavailableReason) -> String? {
        switch reason {
        case .noEnergyNeeded:
            return nil
        case .staleBalance:
            return String(localized: "smartShift.forecast.unavailable.staleBalance",
                          defaultValue: "Energy observations are too old for the solar comparison, so it's paused.")
        case .incompleteBalance:
            return String(localized: "smartShift.forecast.unavailable.incompleteBalance",
                          defaultValue: """
                          Some billing period bank data is missing, so the solar comparison is paused.
                          """)
        case .noFittingRun:
            return String(localized: "smartShift.forecast.unavailable.noFittingRun",
                          defaultValue: """
                          This load is longer than the search horizon. \
                          Try a smaller charge or a faster charging level.
                          """)
        case .incompleteContext:
            return String(localized: "smartShift.forecast.unavailable.incompleteContext",
                          defaultValue: """
                          There is not enough household history yet to estimate expected usage.
                          """)
        case .missingTariff:
            return String(localized: "smartShift.forecast.unavailable.missingTariff",
                          defaultValue: "An active rate plan is needed before costs can be compared.")
        case .incompleteCoverage, .invalidInput:
            // These also stand in for "the view had nothing to evaluate", so the
            // device's own request bookkeeping is the better explanation.
            return nil
        }
    }

    // MARK: - Smart Shift card

    static var awaitingArraySelectionNote: String {
        String(localized: "smartShift.forecast.awaitingArraySelectionNote",
               defaultValue: """
               Choose your solar arrays to add a forecast. \
               Your estimate below already works without it.
               """)
    }

    /// The device state the forecast layer is read from.
    struct Inputs {
        let state: SolarForecastEnhancementState
        let connection: SolarForecastConnectionState
        let cause: SolarForecastUnavailableCause?
        let reason: SolarForecastUnavailableReason?
        let forecastFetchedAt: Date?
        let now: Date
    }

    /// Whether the published batch should price an estimate. A refresh keeps the previous
    /// batch in memory until it is replaced. While that batch is still fresh it keeps
    /// pricing, so the answer doesn't flip to the forecast-free one and back on every reload.
    static func forecastPrices(state: SolarForecastEnhancementState, fetchedAt: Date?, now: Date) -> Bool {
        guard state == .enhanced || state == .loadingWithBasic, let fetchedAt else { return false }
        return (0 ... maximumForecastAge).contains(now.timeIntervalSince(fetchedAt))
    }

    /// What the forecast layer can add to the Smart Shift card.
    static func forecastAvailability(
        _ inputs: Inputs,
        usesAutomaticForecast: Bool,
        automaticStatus: MobileSolarLayoutResponse?
    ) -> ForecastAvailability {
        switch inputs.connection {
        case .checking: return .loading
        case .notConnected:
            return usesAutomaticForecast
                ? .automaticUnavailable(automaticUnavailableNote(status: automaticStatus, reason: inputs.reason))
                : .none
        case .awaitingArraySelection: return .unusable(firstSentence(awaitingArraySelectionNote))
        case .ready: break
        }
        let age = inputs.forecastFetchedAt.map { inputs.now.timeIntervalSince($0) }
        if forecastPrices(state: inputs.state, fetchedAt: inputs.forecastFetchedAt, now: inputs.now) { return .ready }
        if inputs.state == .loadingWithBasic { return .loading }
        if let reason = inputs.reason { return .unusable(firstSentence(enhancementDetail(reason))) }
        return .unusable(firstSentence(causeDetail(inputs.cause,
                                                   forecastIsFutureDated: age.map { $0 < 0 } ?? false)))
    }

    private static func automaticUnavailableNote(
        status: MobileSolarLayoutResponse?, reason: SolarForecastUnavailableReason?
    ) -> String {
        if let reason { return firstSentence(enhancementDetail(reason)) }
        if case .enabled(_, let layout, let setupReason) = status, layout == nil, let setupReason {
            return SolarForecastSettingsStatus.sentence(for: setupReason)
        }
        return String(localized: "smartShift.forecast.automaticUnavailableNote",
                      defaultValue: """
                      The automatic solar forecast is unavailable. \
                      Your estimate uses recent grid history where available.
                      """)
    }

    /// One sentence for a forecast comparison that couldn't run, shown beside the
    /// forecast-free comparison the card falls back to.
    static func forecastUnavailableNote(_ reason: LoadTimingForecastEstimator.UnavailableReason) -> String {
        firstSentence(resultDetail(reason) ?? causeDetail(nil, forecastIsFutureDated: false))
    }

    /// The card shows a single sentence, so a detail's guidance is trimmed to its
    /// first sentence here. Localized details must keep the ". " sentence break.
    static func firstSentence(_ text: String) -> String {
        guard let end = text.range(of: ". ") else { return text }
        return String(text[..<end.lowerBound]) + "."
    }

    private static func enhancementDetail(_ reason: SolarForecastUnavailableReason) -> String {
        switch reason {
        case .requestFailed:
            return String(localized: "smartShift.forecast.enhancement.requestFailed",
                          defaultValue: """
                          This device could not reach your server for household data. \
                          Check the app is signed in and online, then pull down to retry.
                          """)
        case .serverOutdated:
            return String(localized: "smartShift.forecast.enhancement.serverOutdated",
                          defaultValue: """
                          This app build is newer than the server it is talking to, \
                          so household data cannot be loaded yet. Nothing is wrong with your data.
                          """)
        case .contextInvalid:
            // `asOf` is a server timestamp read against this device's clock, so a
            // mis-set device clock lands here. Blaming the server would send the
            // user to file a bug that does not exist, and there is no in-app way to
            // file one anyway — so point at the clock, which the user can fix.
            return String(localized: "smartShift.forecast.enhancement.contextInvalid",
                          defaultValue: """
                          This device could not use your household profile, which is \
                          timestamped by your server. Check this device's date and time, \
                          then pull down to retry.
                          """)
        case .contextMalformed:
            // The payload is unusable no matter what the clock says, so this must
            // not send someone to adjust their date. Say what is actually true
            // without inventing a fix or inviting a bug report about the server.
            return String(localized: "smartShift.forecast.enhancement.contextMalformed",
                          defaultValue: """
                          The household profile your server sent could not be read by this \
                          app version, so start times cannot be compared right now. \
                          Pull down to retry.
                          """)
        case .contextUnavailable:
            return String(localized: "smartShift.forecast.enhancement.contextUnavailable",
                          defaultValue: """
                          This device could not read your household profile, so no start \
                          time can be compared. It fills in as more energy data arrives.
                          """)
        case .insufficientHistory, .timestampMisaligned, .forecastNotUsable, .billUnavailable, .siteMismatch:
            return enhancementDataDetail(reason)
        }
    }

    private static func enhancementDataDetail(_ reason: SolarForecastUnavailableReason) -> String {
        switch reason {
        case .insufficientHistory:
            // The profile is built from the last 14 days only, so a site with years
            // of history can still fail here. Say so plainly rather than implying the
            // site has no history at all.
            return String(localized: "smartShift.forecast.enhancement.insufficientHistory",
                          defaultValue: """
                          Your household profile needs at least 5 complete days in the \
                          last 14 days. Your energy history is intact, but too many of those recent days have gaps \
                          to compare start times. It will resolve itself once those days fill in.
                          """)
        case .timestampMisaligned:
            return String(localized: "smartShift.forecast.enhancement.timestampMisaligned",
                          defaultValue: """
                          Your energy readings exist, but their timestamps do not line up \
                          with this site's local time, so a household profile cannot be built. This is a data \
                          problem rather than a missing-history one.
                          """)
        case .forecastNotUsable:
            return String(localized: "smartShift.forecast.enhancement.forecastNotUsable",
                          defaultValue: "The saved forecast could not be used. Pull down to refresh it.")
        case .billUnavailable:
            return String(localized: "smartShift.forecast.enhancement.billUnavailable",
                          defaultValue: "Bill data could not be refreshed, so costs cannot be compared yet.")
        case .siteMismatch:
            return String(localized: "smartShift.forecast.enhancement.siteMismatch",
                          defaultValue: "Bill and household data disagree about this site. Pull down to retry.")
        case .requestFailed, .serverOutdated, .contextInvalid, .contextMalformed, .contextUnavailable:
            return enhancementDetail(reason)
        }
    }

    private static func causeDetail(
        _ cause: SolarForecastUnavailableCause?,
        forecastIsFutureDated: Bool
    ) -> String {
        switch cause {
        case .unauthorized:
            return String(localized: "smartShift.forecast.cause.unauthorized",
                          defaultValue: """
                          The forecast provider rejected the request. \
                          Retry from Solar forecast settings.
                          """)
        case .rateLimited:
            return String(localized: "smartShift.forecast.cause.rateLimited",
                          defaultValue: "The forecast provider is limiting requests. Retry later today.")
        case .requestFailed:
            return String(localized: "smartShift.forecast.cause.requestFailed",
                          defaultValue: """
                          The forecast provider could not be reached. \
                          Retry when you have a connection.
                          """)
        case .unknownResource:
            return String(localized: "smartShift.forecast.cause.unknownResource",
                          defaultValue: """
                          The forecast provider does not recognise this location. \
                          Retry from Solar forecast settings.
                          """)
        case .invalidForecast:
            return String(localized: "smartShift.forecast.cause.invalidForecast",
                          defaultValue: """
                          An array returned no usable forecast. \
                          Retry the array selection or refresh.
                          """)
        case .storageFailure, .cleanupFailure:
            return String(localized: "smartShift.forecast.cause.storageUnusable",
                          defaultValue: "Saved forecast data could not be used. Retry a refresh.")
        case .budgetExhausted:
            return String(localized: "smartShift.forecast.cause.budgetExhausted",
                          defaultValue: "This device has used its forecast allowance for today. Try again tomorrow.")
        case .deferred:
            return String(localized: "smartShift.forecast.cause.deferred",
                          defaultValue: "Requests are paused until the daily limit resets. Retry tomorrow.")
        case nil:
            // A future-dated forecast reaches the fallback only because its age
            // cannot be checked, so it needs its own note rather than the
            // "too old or incomplete" wording, which is false here.
            return forecastIsFutureDated
                ? futureDatedForecastNote
                : String(localized: "smartShift.forecast.cause.tooOldOrIncomplete",
                         defaultValue: "The forecast was too old or incomplete to use. Pull down to refresh it.")
        }
    }
}
