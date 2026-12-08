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
    private struct PendingCycle: Equatable {
        let cycleKey: String
        let signature: String
    }

    private static let deliveredKeysDefaultsKey = "pwusage.evChargeNudges.delivered.v3"
    private static let pendingCyclesDefaultsKey = "pwusage.evChargeNudges.pending.v3"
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
        guard Self.isAuthorized(status), forecast.hasCalendars else {
            await clearPendingNotifications(for: siteID)
            return status
        }

        let prefix = "ev-charge-\(siteID)-"
        let pendingIDs = Set(await center.pendingNotificationIdentifiers())
        var deliveredCycles = storedDeliveredCycles()
        var pendingCycles = storedPendingCycles()
        promoteDeliveredCycles(
            prefix: prefix, pendingIDs: pendingIDs,
            pendingCycles: &pendingCycles, deliveredCycles: &deliveredCycles
        )

        let activePlans = EvChargeNotificationPlanner.planNotifications(
            siteID: siteID,
            forecast: forecast,
            now: now,
            deliveredCycleKeys: deliveredCycles
        )
        let wantedIDs = Set(activePlans.map(\.identifier))
        let staleIDs = pendingIDs.filter { $0.hasPrefix(prefix) && !wantedIDs.contains($0) }
        if !staleIDs.isEmpty {
            center.removePendingNotificationRequests(withIdentifiers: Array(staleIDs))
            for id in staleIDs {
                pendingCycles.removeValue(forKey: id)
            }
        }

        let timeZone = TimeZone(identifier: forecast.timeZone) ?? .gmt
        for plan in activePlans {
            let signature = Self.planSignature(plan)
            if pendingIDs.contains(plan.identifier),
               pendingCycles[plan.identifier] == PendingCycle(cycleKey: plan.cycleKey, signature: signature) {
                continue
            }
            guard let request = Self.makeNotificationRequest(for: plan, timeZone: timeZone) else { continue }
            do {
                try await center.addNotificationRequest(request)
                pendingCycles[plan.identifier] = PendingCycle(cycleKey: plan.cycleKey, signature: signature)
            } catch {
                continue
            }
        }

        saveDeliveredCycles(deliveredCycles)
        savePendingCycles(pendingCycles)
        return status
    }

    func clearPendingNotifications(for siteID: String) async {
        let prefix = "ev-charge-\(siteID)-"
        let pendingIDs = Set(await center.pendingNotificationIdentifiers())
        var deliveredCycles = storedDeliveredCycles()
        var pendingCycles = storedPendingCycles()
        promoteDeliveredCycles(
            prefix: prefix, pendingIDs: pendingIDs,
            pendingCycles: &pendingCycles, deliveredCycles: &deliveredCycles
        )
        let matching = pendingIDs.filter { $0.hasPrefix(prefix) }
        if !matching.isEmpty {
            center.removePendingNotificationRequests(withIdentifiers: Array(matching))
            for id in matching {
                pendingCycles.removeValue(forKey: id)
            }
        }
        saveDeliveredCycles(deliveredCycles)
        savePendingCycles(pendingCycles)
    }

    func clearAllPendingNotifications() async {
        let pendingIDs = await center.pendingNotificationIdentifiers()
        let matching = pendingIDs.filter { $0.hasPrefix("ev-charge-") }
        if !matching.isEmpty {
            center.removePendingNotificationRequests(withIdentifiers: matching)
        }
        savePendingCycles([:])
    }

    private func promoteDeliveredCycles(
        prefix: String,
        pendingIDs: Set<String>,
        pendingCycles: inout [String: PendingCycle],
        deliveredCycles: inout Set<String>
    ) {
        let deliveredIDs = pendingCycles.keys.filter { $0.hasPrefix(prefix) && !pendingIDs.contains($0) }
        for id in deliveredIDs {
            if let record = pendingCycles.removeValue(forKey: id) {
                deliveredCycles.insert(record.cycleKey)
            }
        }
    }

    private func storedDeliveredCycles() -> Set<String> {
        Set(userDefaults.stringArray(forKey: Self.deliveredKeysDefaultsKey) ?? [])
    }

    private func saveDeliveredCycles(_ keys: Set<String>) {
        let trimmed = Array(keys.sorted().suffix(Self.maximumStoredKeys))
        userDefaults.set(trimmed, forKey: Self.deliveredKeysDefaultsKey)
    }

    private func storedPendingCycles() -> [String: PendingCycle] {
        guard let raw = userDefaults.dictionary(forKey: Self.pendingCyclesDefaultsKey) as? [String: [String: String]]
        else { return [:] }
        var result: [String: PendingCycle] = [:]
        for (id, entry) in raw {
            if let cycleKey = entry["cycleKey"], let signature = entry["signature"] {
                result[id] = PendingCycle(cycleKey: cycleKey, signature: signature)
            }
        }
        return result
    }

    private func savePendingCycles(_ cycles: [String: PendingCycle]) {
        let encoded = cycles.mapValues { ["cycleKey": $0.cycleKey, "signature": $0.signature] }
        userDefaults.set(encoded, forKey: Self.pendingCyclesDefaultsKey)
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
