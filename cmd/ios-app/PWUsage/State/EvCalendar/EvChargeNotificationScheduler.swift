import Foundation
import PWUsageCore
import UserNotifications

@MainActor
protocol EvChargeNotificationCenter: AnyObject {
    func authorizationStatus() async -> UNAuthorizationStatus
    func requestAuthorization() async throws -> Bool
    func pendingNotificationIdentifiers() async -> [String]
    func addNotificationRequest(_ request: UNNotificationRequest) async throws
    func removePendingNotificationRequests(withIdentifiers identifiers: [String])
}

@MainActor
final class SystemEvChargeNotificationCenter: EvChargeNotificationCenter {
    static let shared = SystemEvChargeNotificationCenter()
    private var center: UNUserNotificationCenter { .current() }

    func authorizationStatus() async -> UNAuthorizationStatus {
        let settings = await center.notificationSettings()
        return settings.authorizationStatus
    }

    func requestAuthorization() async throws -> Bool {
        try await center.requestAuthorization(options: [.alert, .sound])
    }

    func pendingNotificationIdentifiers() async -> [String] {
        let requests = await center.pendingNotificationRequests()
        return requests.map(\.identifier)
    }

    func addNotificationRequest(_ request: UNNotificationRequest) async throws {
        try await center.add(request)
    }

    func removePendingNotificationRequests(withIdentifiers identifiers: [String]) {
        center.removePendingNotificationRequests(withIdentifiers: identifiers)
    }
}

@MainActor
final class EvChargeNotificationScheduler {
    private static let deliveredKeysDefaultsKey = "pwusage.evChargeNudges.delivered.v2"
    private static let maximumStoredKeys = 48

    private let center: any EvChargeNotificationCenter
    private let userDefaults: UserDefaults

    init(
        center: any EvChargeNotificationCenter = SystemEvChargeNotificationCenter.shared,
        userDefaults: UserDefaults = .standard
    ) {
        self.center = center
        self.userDefaults = userDefaults
    }

    func authorizationStatus() async -> UNAuthorizationStatus {
        await center.authorizationStatus()
    }

    func requestAuthorization() async -> UNAuthorizationStatus {
        _ = try? await center.requestAuthorization()
        return await center.authorizationStatus()
    }

    func sync(siteID: String, forecast: EvCalendarForecast, now: Date) async -> UNAuthorizationStatus {
        let status = await center.authorizationStatus()
        guard Self.isAuthorized(status) else {
            await clearPendingNotifications(for: siteID)
            return status
        }

        guard forecast.hasCalendars else {
            await clearPendingNotifications(for: siteID)
            return status
        }

        let tracked = storedCycleSignatures()
        let pendingIDs = Set(await center.pendingNotificationIdentifiers())
        let activePlans = EvChargeNotificationPlanner.planNotifications(
            siteID: siteID,
            forecast: forecast,
            now: now,
            deliveredCycleKeys: []
        )
        let prefix = "ev-charge-\(siteID)-"
        let wantedIDs = Set(activePlans.map(\.identifier))
        let staleIDs = pendingIDs.filter { $0.hasPrefix(prefix) && !wantedIDs.contains($0) }
        if !staleIDs.isEmpty {
            center.removePendingNotificationRequests(withIdentifiers: Array(staleIDs))
        }

        // Cycles already tracked that are no longer pending have fired (never reschedule).
        // Cycles still pending are skipped when unchanged, or replaced if the charging plan moved.
        let timeZone = TimeZone(identifier: forecast.timeZone) ?? .gmt
        var updatedSignatures = tracked
        for plan in activePlans {
            let signature = Self.planSignature(plan)
            if let existing = tracked[plan.cycleKey] {
                if !pendingIDs.contains(plan.identifier) || existing == signature {
                    continue
                }
            }
            guard let request = Self.makeNotificationRequest(for: plan, timeZone: timeZone) else { continue }
            do {
                try await center.addNotificationRequest(request)
                updatedSignatures[plan.cycleKey] = signature
            } catch {
                // Keep cycle key unmarked so the next refresh retries scheduling.
                continue
            }
        }
        saveCycleSignatures(updatedSignatures)
        return status
    }

    func clearPendingNotifications(for siteID: String) async {
        let prefix = "ev-charge-\(siteID)-"
        let pendingIDs = await center.pendingNotificationIdentifiers()
        let matching = pendingIDs.filter { $0.hasPrefix(prefix) }
        if !matching.isEmpty {
            center.removePendingNotificationRequests(withIdentifiers: matching)
        }
    }

    func clearAllPendingNotifications() async {
        let pendingIDs = await center.pendingNotificationIdentifiers()
        let matching = pendingIDs.filter { $0.hasPrefix("ev-charge-") }
        if !matching.isEmpty {
            center.removePendingNotificationRequests(withIdentifiers: matching)
        }
    }

    private func storedCycleSignatures() -> [String: String] {
        userDefaults.dictionary(forKey: Self.deliveredKeysDefaultsKey) as? [String: String] ?? [:]
    }

    private func saveCycleSignatures(_ signatures: [String: String]) {
        let keptKeys = Array(signatures.keys.sorted().suffix(Self.maximumStoredKeys))
        var trimmed: [String: String] = [:]
        for key in keptKeys {
            trimmed[key] = signatures[key]
        }
        userDefaults.set(trimmed, forKey: Self.deliveredKeysDefaultsKey)
    }

    private static func planSignature(_ plan: EvChargeNotificationRequest) -> String {
        "\(Int(plan.fireDate.timeIntervalSince1970))|\(plan.body)"
    }

    private static func isAuthorized(_ status: UNAuthorizationStatus) -> Bool {
        switch status {
        case .authorized, .provisional, .ephemeral: true
        case .notDetermined, .denied: false
        @unknown default: false
        }
    }

    private static func makeNotificationRequest(
        for plan: EvChargeNotificationRequest,
        timeZone: TimeZone
    ) -> UNNotificationRequest? {
        let content = UNMutableNotificationContent()
        content.title = plan.title
        content.body = plan.body
        content.sound = .default
        content.userInfo = ["deepLink": plan.deepLinkURL.absoluteString]

        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        var components = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: plan.fireDate)
        components.calendar = calendar
        components.timeZone = timeZone
        let trigger = UNCalendarNotificationTrigger(dateMatching: components, repeats: false)
        return UNNotificationRequest(identifier: plan.identifier, content: content, trigger: trigger)
    }
}
