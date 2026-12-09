import Foundation
import PWUsageCore

/// What the Solar System screen, its Settings row and the banner say about finding a site's
/// solar system. Counts are the server's stored days and its latest clear-day pass; there is no
/// checked-days count and no denominator, since the search can extend.
struct SiteHistoryPresentation: Equatable {
    enum Phase: Equatable {
        case loading, waiting, needsLocation, needsReconnect, foundImproving, foundFinal, unavailable
    }

    enum Action: Equatable { case addLocation, reconnectTesla, useExactLocation }

    static var title: String {
        String(localized: "settings.siteHistory.title", defaultValue: "Finding your solar system")
    }

    let phase: Phase
    /// The short value on the Settings row.
    let rowValue: String
    /// The one line under the visual; empty once found, when the System card says it all.
    let statusLine: String
    let action: Action?
    let accessibilitySummary: String
    let showsBanner: Bool
    let downloadedDays: Int
    let producingDays: Int
    let clearDays: Int
    /// "96 days downloaded, 21 clear", just the downloaded days before the first pass, or empty.
    let countsText: String

    /// `hasManualLayout`: the owner edited the system, so the Settings row says Configured instead of
    /// what the search found.
    init(
        status: SiteHistoryStatus?, now: Date, timeZone: TimeZone = .current, hasManualLayout: Bool = false,
        locale: Locale = .current
    ) {
        downloadedDays = status?.downloadedDays ?? 0
        producingDays = status?.producingDays ?? 0
        clearDays = status?.clearDays ?? 0
        countsText = Self.counts(status, locale: locale)
        let phase = Self.phase(status, now: now)
        self.phase = phase
        let wording = Self.wording(phase, status: status, now: now, timeZone: timeZone, locale: locale)
        rowValue = hasManualLayout
            ? String(localized: "settings.siteHistory.row.configured",
                     defaultValue: "Configured", locale: locale)
            : wording.row
        statusLine = wording.line
        action = Self.action(phase, status: status)
        let isActive = status?.onboarding?.phase == .active
        let showsForPhase = switch phase {
        case .loading, .waiting: isActive
        case .needsLocation: status?.onboarding != nil
        case .needsReconnect, .foundImproving, .foundFinal, .unavailable: false
        }
        // A found system nobody has seen stays up in any phase, until it is seen.
        showsBanner = showsForPhase || status?.isRevealOwed == true
        accessibilitySummary = Self.summary(line: wording.line, status: status, locale: locale)
    }

    // MARK: - Phase

    private static func phase(_ status: SiteHistoryStatus?, now: Date) -> Phase {
        guard let status else { return .loading }
        let progressPhase = status.onboarding?.phase
        if case .paused? = progressPhase { return .needsReconnect }
        if let layout = status.layout {
            let stillLoading = progressPhase == .active
            return layout.confidence == .high || !stillLoading ? .foundFinal : .foundImproving
        }
        if case .finished(.historyUnavailable)? = progressPhase { return .unavailable }
        if status.location == .none { return .needsLocation }
        switch progressPhase {
        case nil, .active, .finished(.locationNeeded):
            let waitingUntil = [status.throttledUntil, status.onboarding?.nextAttemptAt].compactMap(\.self).max()
            return (waitingUntil ?? .distantPast) > now ? .waiting : .loading
        case .finished, .paused:
            return .unavailable
        }
    }

    private static func action(_ phase: Phase, status: SiteHistoryStatus?) -> Action? {
        switch phase {
        case .needsLocation: return .addLocation
        case .needsReconnect:
            return status?.onboarding?.phase == .paused(.reconnectTesla) ? .reconnectTesla : nil
        case .unavailable:
            return status?.location == .estimated ? .useExactLocation : nil
        case .loading, .waiting, .foundImproving, .foundFinal: return nil
        }
    }

    // MARK: - Wording

    private static func wording(
        _ phase: Phase, status: SiteHistoryStatus?, now: Date, timeZone: TimeZone, locale: Locale
    ) -> (row: String, line: String) {
        let counts = Self.counts(status, locale: locale)
        switch phase {
        case .loading:
            let row = String(localized: "settings.siteHistory.row.loading",
                             defaultValue: "Loading", locale: locale)
            let line = status?.onboarding == nil && counts.isEmpty
                ? String(localized: "settings.siteHistory.line.startsSoon",
                         defaultValue: "Starts soon", locale: locale)
                : counts
            return (row, line)
        case .waiting:
            let until = [status?.throttledUntil, status?.onboarding?.nextAttemptAt].compactMap(\.self).max() ?? now
            let isTesla = (status?.throttledUntil ?? .distantPast) > now
            let when = time(until, now: now, timeZone, locale: locale)
            let line = isTesla
                ? String(localized: "settings.siteHistory.line.waitingTesla",
                         defaultValue: "Tesla is limiting requests. Continues after \(when).",
                         locale: locale)
                : String(localized: "settings.siteHistory.line.waiting",
                         defaultValue: "Continues after \(when).", locale: locale)
            return (String(localized: "settings.siteHistory.row.waiting",
                           defaultValue: "Waiting", locale: locale), line)
        case .needsLocation:
            return (String(localized: "settings.siteHistory.row.needsLocation",
                           defaultValue: "Needs Location", locale: locale),
                    String(localized: "settings.siteHistory.line.needsLocation",
                           defaultValue: "Add your location to find your solar system", locale: locale))
        case .needsReconnect:
            let signIn = status?.onboarding?.phase == .paused(.signIn)
            let line = signIn
                ? String(localized: "settings.siteHistory.line.reconnectSignIn",
                         defaultValue: "Sign in again to keep loading history", locale: locale)
                : String(localized: "settings.siteHistory.line.reconnectTesla",
                         defaultValue: "Reconnect Tesla to keep loading history", locale: locale)
            return (String(localized: "settings.siteHistory.row.paused",
                           defaultValue: "Paused", locale: locale), line)
        case .foundImproving:
            return (String(localized: "settings.siteHistory.row.improving",
                           defaultValue: "Improving", locale: locale), "")
        case .foundFinal:
            return (String(localized: "settings.siteHistory.row.found",
                           defaultValue: "Found", locale: locale), "")
        case .unavailable:
            return unavailable(status?.onboarding?.phase, locale: locale)
        }
    }

    private static func unavailable(
        _ phase: SiteHistoryStatus.Onboarding.Phase?, locale: Locale
    ) -> (row: String, line: String) {
        let notFound = String(localized: "settings.siteHistory.row.notFound",
                              defaultValue: "Not Found", locale: locale)
        switch phase {
        case .finished(.historyUnavailable):
            return (String(localized: "settings.siteHistory.row.unavailable",
                           defaultValue: "Unavailable", locale: locale),
                    String(localized: "settings.siteHistory.line.historyUnavailable",
                           defaultValue: "History isn’t available for this site yet", locale: locale))
        case .finished(.noSolarProduction):
            return (notFound,
                    String(localized: "settings.siteHistory.line.noSolarProduction",
                           defaultValue: "No solar production found", locale: locale))
        case .finished(.detectorNeedsOtherAction):
            return (notFound,
                    String(localized: "settings.siteHistory.line.detectorNeedsOtherAction",
                           defaultValue: "Couldn’t find a layout from this history", locale: locale))
        default:
            return (notFound,
                    String(localized: "settings.siteHistory.line.notEnoughClearDays",
                           defaultValue: "Not enough clear days to find a layout yet", locale: locale))
        }
    }

    private static func counts(_ status: SiteHistoryStatus?, locale: Locale) -> String {
        guard let status, status.downloadedDays > 0 else { return "" }
        let downloaded = days(status.downloadedDays, locale: locale)
        return status.producingDays > 0
            ? String(localized: "settings.siteHistory.counts.withClear",
                     defaultValue: """
                     \(downloaded) downloaded, \
                     \(status.clearDays, format: .number.locale(locale)) clear
                     """,
                     locale: locale)
            : String(localized: "settings.siteHistory.counts.downloadedOnly",
                     defaultValue: "\(downloaded) downloaded", locale: locale)
    }

    private static func summary(line: String, status: SiteHistoryStatus?, locale: Locale) -> String {
        if let layout = status?.layout {
            return line.isEmpty
                ? describe(layout, locale: locale)
                : String(localized: "settings.siteHistory.summary.describeLine",
                         defaultValue: "\(describe(layout, locale: locale)) \(line).", locale: locale)
        }
        let title = String(localized: "settings.siteHistory.title",
                           defaultValue: "Finding your solar system", locale: locale)
        let counts = counts(status, locale: locale)
        switch (counts.isEmpty, line.isEmpty || line == counts) {
        case (true, true):
            return String(localized: "settings.siteHistory.summary.titleOnly",
                          defaultValue: "\(title).", locale: locale)
        case (true, false):
            return String(localized: "settings.siteHistory.summary.titleLine",
                          defaultValue: "\(title). \(line).", locale: locale)
        case (false, true):
            return String(localized: "settings.siteHistory.summary.titleCounts",
                          defaultValue: "\(title). \(counts).", locale: locale)
        case (false, false):
            return String(localized: "settings.siteHistory.summary.titleCountsLine",
                          defaultValue: "\(title). \(counts). \(line).", locale: locale)
        }
    }

    // describe() variant matrix — dimension → key:
    //   panel-group clause present × facing clause present:
    //     false × false: settings.siteHistory.describe.bare
    //     false × true:  settings.siteHistory.describe.facingOnly
    //     true  × false: settings.siteHistory.describe.groupsOnly
    //     true  × true:  settings.siteHistory.describe.groupsFacing
    /// "Solar system: 8.8 kilowatts, two panel groups, main group facing south-southwest, tilted
    /// 22 degrees, medium confidence."
    static func describe(_ layout: SolarLayout, locale: Locale = .current) -> String {
        let total = layout.planes.reduce(0) { $0 + $1.dcKwp }
        let sizeStyle = FloatingPointFormatStyle<Double>.number
            .precision(.fractionLength(1)).locale(locale)
        let size = String(localized: "settings.siteHistory.describe.size",
                          defaultValue: """
                          Solar system: \
                          \(total, format: sizeStyle) kilowatts
                          """,
                          locale: locale)
        let confidence = confidenceWord(layout.confidence, locale: locale)
        // Plural arg order is contractual — see catalog comment on settings.siteHistory.describe.panelGroups.
        let groups = layout.planes.count > 1
            ? String(localized: "settings.siteHistory.describe.panelGroups",
                     defaultValue: """
                     \(layout.planes.count) \(spelled(layout.planes.count, locale: locale)) panel groups
                     """,
                     locale: locale)
            : nil
        let facing = layout.planes.max(by: { $0.dcKwp < $1.dcKwp }).map { main in
            facingClause(main, isMainGroup: layout.planes.count > 1, locale: locale)
        }
        switch (groups, facing) {
        case (nil, nil):
            return String(localized: "settings.siteHistory.describe.bare",
                          defaultValue: "\(size), \(confidence) confidence.", locale: locale)
        case (nil, let facing?):
            return String(localized: "settings.siteHistory.describe.facingOnly",
                          defaultValue: "\(size), \(facing), \(confidence) confidence.", locale: locale)
        case (let groups?, nil):
            return String(localized: "settings.siteHistory.describe.groupsOnly",
                          defaultValue: "\(size), \(groups), \(confidence) confidence.", locale: locale)
        case (let groups?, let facing?):
            return String(localized: "settings.siteHistory.describe.groupsFacing",
                          defaultValue: "\(size), \(groups), \(facing), \(confidence) confidence.",
                          locale: locale)
        }
    }

    private static func facingClause(
        _ main: SolarLayoutPlane, isMainGroup: Bool, locale: Locale
    ) -> String {
        let compass = SolarSystemCompass.name(main.azimuth, locale: locale)
        let tilt = Int(main.tilt.rounded())
        return isMainGroup
            ? String(localized: "settings.siteHistory.describe.mainGroupFacing",
                     defaultValue: """
                     main group facing \(compass), \
                     tilted \(tilt, format: .number.grouping(.never)) degrees
                     """,
                     locale: locale)
            : String(localized: "settings.siteHistory.describe.facing",
                     defaultValue: """
                     facing \(compass), \
                     tilted \(tilt, format: .number.grouping(.never)) degrees
                     """,
                     locale: locale)
    }

    private static func confidenceWord(_ confidence: SolarLayoutConfidence, locale: Locale) -> String {
        switch confidence {
        case .high:
            return String(localized: "settings.siteHistory.confidence.high",
                          defaultValue: "high", locale: locale)
        case .medium:
            return String(localized: "settings.siteHistory.confidence.medium",
                          defaultValue: "medium", locale: locale)
        }
    }

    private static func spelled(_ number: Int, locale: Locale) -> String {
        // FormatStyle has no spell-out presentation for plain numbers, so the explicit
        // locale is forwarded into the NumberFormatter instead.
        let formatter = NumberFormatter()
        formatter.numberStyle = .spellOut
        formatter.locale = locale
        return formatter.string(for: number) ?? number.formatted(.number.locale(locale))
    }

    static func days(_ count: Int, locale: Locale = .current) -> String {
        String(localized: "settings.siteHistory.days",
               defaultValue: "\(count) days",
               locale: locale)
    }

    /// A time today, or a date and time further out.
    private static func time(_ date: Date, now: Date, _ timeZone: TimeZone, locale: Locale) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        var style = calendar.isDate(date, inSameDayAs: now)
            ? Date.FormatStyle(date: .omitted, time: .shortened)
            : Date.FormatStyle(date: .abbreviated, time: .shortened)
        style.timeZone = timeZone
        style.locale = locale
        return date.formatted(style)
    }
}

/// Compass names for a direction in degrees. The abbreviation and name builders below are
/// index-aligned: entry *n* of each is the same point of the compass (`index(_:)`), so keep
/// both arrays in the same N, NNE, NE, … order when adding or removing a point.
enum SolarSystemCompass {
    private static func index(_ azimuth: Double) -> Int {
        let normalized = (azimuth.truncatingRemainder(dividingBy: 360) + 360).truncatingRemainder(dividingBy: 360)
        return Int((normalized / 22.5).rounded()) % 16
    }

    /// "SSW".
    static func abbreviation(_ azimuth: Double, locale: Locale = .current) -> String {
        localizedAbbreviations(locale: locale)[index(azimuth)]
    }

    private static func localizedAbbreviations(locale: Locale) -> [String] {
        [
            String(localized: "settings.compass.abbreviation.north", defaultValue: "N", locale: locale),
            String(localized: "settings.compass.abbreviation.northNortheast", defaultValue: "NNE", locale: locale),
            String(localized: "settings.compass.abbreviation.northeast", defaultValue: "NE", locale: locale),
            String(localized: "settings.compass.abbreviation.eastNortheast", defaultValue: "ENE", locale: locale),
            String(localized: "settings.compass.abbreviation.east", defaultValue: "E", locale: locale),
            String(localized: "settings.compass.abbreviation.eastSoutheast", defaultValue: "ESE", locale: locale),
            String(localized: "settings.compass.abbreviation.southeast", defaultValue: "SE", locale: locale),
            String(localized: "settings.compass.abbreviation.southSoutheast", defaultValue: "SSE", locale: locale),
            String(localized: "settings.compass.abbreviation.south", defaultValue: "S", locale: locale),
            String(localized: "settings.compass.abbreviation.southSouthwest", defaultValue: "SSW", locale: locale),
            String(localized: "settings.compass.abbreviation.southwest", defaultValue: "SW", locale: locale),
            String(localized: "settings.compass.abbreviation.westSouthwest", defaultValue: "WSW", locale: locale),
            String(localized: "settings.compass.abbreviation.west", defaultValue: "W", locale: locale),
            String(localized: "settings.compass.abbreviation.westNorthwest", defaultValue: "WNW", locale: locale),
            String(localized: "settings.compass.abbreviation.northwest", defaultValue: "NW", locale: locale),
            String(localized: "settings.compass.abbreviation.northNorthwest", defaultValue: "NNW", locale: locale)
        ]
    }

    /// "south-southwest", for VoiceOver.
    static func name(_ azimuth: Double, locale: Locale = .current) -> String {
        localizedNames(locale: locale)[index(azimuth)]
    }

    /// The name at a 16-point index (0 = north, 2 = northeast, …), for callers that already
    /// picked a coarser point — the eight-point forecast names are the even indices.
    static func name(index: Int, locale: Locale = .current) -> String {
        precondition((0 ..< 16).contains(index),
                     "16-point index from a normalized azimuth is 0...15; the sole production caller " +
                         "bounds it to even 0...14 via the 8-point mapping")
        return localizedNames(locale: locale)[index]
    }

    private static func localizedNames(locale: Locale) -> [String] {
        [
            String(localized: "settings.compass.north", defaultValue: "north", locale: locale),
            String(localized: "settings.compass.northNortheast", defaultValue: "north-northeast", locale: locale),
            String(localized: "settings.compass.northeast", defaultValue: "northeast", locale: locale),
            String(localized: "settings.compass.eastNortheast", defaultValue: "east-northeast", locale: locale),
            String(localized: "settings.compass.east", defaultValue: "east", locale: locale),
            String(localized: "settings.compass.eastSoutheast", defaultValue: "east-southeast", locale: locale),
            String(localized: "settings.compass.southeast", defaultValue: "southeast", locale: locale),
            String(localized: "settings.compass.southSoutheast", defaultValue: "south-southeast", locale: locale),
            String(localized: "settings.compass.south", defaultValue: "south", locale: locale),
            String(localized: "settings.compass.southSouthwest", defaultValue: "south-southwest", locale: locale),
            String(localized: "settings.compass.southwest", defaultValue: "southwest", locale: locale),
            String(localized: "settings.compass.westSouthwest", defaultValue: "west-southwest", locale: locale),
            String(localized: "settings.compass.west", defaultValue: "west", locale: locale),
            String(localized: "settings.compass.westNorthwest", defaultValue: "west-northwest", locale: locale),
            String(localized: "settings.compass.northwest", defaultValue: "northwest", locale: locale),
            String(localized: "settings.compass.northNorthwest", defaultValue: "north-northwest", locale: locale)
        ]
    }
}
