import Foundation

/// The words and the action of the Solar System screen's "older history" row and the tab accessory.
struct SiteDeepHistoryPresentation: Equatable {
    enum Action: Equatable { case load, continueLoading, stop, reconnectTesla }

    let title: String
    let statusLine: String
    let action: Action?
    /// The accessory's second line while loading.
    let accessoryDetail: String

    init(status: SiteDeepHistoryModel.Status) {
        let back = Self.backText(status)
        let loaded = status.daysLoaded > 0
            ? String(localized: "solar.deepHistory.loadedDays",
                     defaultValue: "\(SiteHistoryPresentation.days(status.daysLoaded)) loaded")
            : ""
        title = String(localized: "solar.deepHistory.title", defaultValue: "Older History")
        switch (back.isEmpty, loaded.isEmpty) {
        case (false, false):
            accessoryDetail = String(localized: "solar.deepHistory.accessoryJoin",
                                     defaultValue: "\(back) · \(loaded)")
        case (false, true):
            accessoryDetail = back
        case (true, false):
            accessoryDetail = loaded
        case (true, true):
            accessoryDetail = ""
        }
        (statusLine, action) = Self.makeStatusLine(status: status, accessoryDetail: accessoryDetail)
    }

    private static func makeStatusLine(
        status: SiteDeepHistoryModel.Status,
        accessoryDetail: String
    ) -> (String, Action?) {
        switch status.phase {
        case .idle where status.loadedBack == nil:
            return (String(
                localized: "solar.deepHistory.idleLoad",
                defaultValue: "Load every earlier day Tesla still has for this site. It can take a few minutes."),
            .load)
        case .idle:
            return (String(localized: "solar.deepHistory.idleLoaded",
                           defaultValue: "Loaded back to \(status.loadedBack.map(Self.format) ?? "")."),
                    .continueLoading)
        case .running:
            if accessoryDetail.isEmpty {
                return (String(localized: "solar.deepHistory.running",
                               defaultValue: "Loading older history."), .stop)
            }
            let running = String(localized: "solar.deepHistory.running",
                                 defaultValue: "Loading older history.")
            return (String(localized: "solar.deepHistory.sentenceJoin",
                           defaultValue: "\(running) \(accessoryDetail)"), .stop)
        case .waiting:
            return (String(localized: "solar.deepHistory.waiting",
                           defaultValue: "Waiting for Tesla, then loading continues. \(accessoryDetail)"),
                    .stop)
        case .paused(.reconnectTesla):
            return (String(localized: "solar.deepHistory.pausedReconnect",
                           defaultValue: "Reconnect Tesla to keep loading older history."),
                    .reconnectTesla)
        case .paused(.signIn):
            return (String(localized: "solar.deepHistory.pausedSignIn",
                           defaultValue: "Sign in again to keep loading older history."),
                    nil)
        case .finished:
            return (status.loadedBack.map {
                String(localized: "solar.deepHistory.finished",
                       defaultValue: "All available history is loaded, back to \(Self.format($0)).")
            } ?? String(localized: "solar.deepHistory.finishedNone",
                        defaultValue: "There is no older history to load."),
            nil)
        case .unavailable:
            return (String(localized: "solar.deepHistory.unavailable",
                           defaultValue: "Older history isn’t available for this site yet."),
                    nil)
        }
    }

    private static func backText(_ status: SiteDeepHistoryModel.Status) -> String {
        status.loadedBack.map {
            String(localized: "solar.deepHistory.backTo", defaultValue: "Back to \(format($0))")
        } ?? ""
    }

    /// "Mar 3, 2023" for a "yyyy-MM-dd" day.
    static func format(_ day: String) -> String {
        let parser = DateFormatter()
        parser.calendar = Calendar(identifier: .gregorian)
        parser.locale = Locale(identifier: "en_US_POSIX")
        parser.timeZone = .gmt
        parser.dateFormat = "yyyy-MM-dd"
        guard let date = parser.date(from: day) else { return day }
        return date.formatted(Date.FormatStyle(date: .abbreviated, time: .omitted, timeZone: .gmt))
    }
}
