#if DEBUG
    import Foundation
    import PWUsageCore

    /// Local-only fixtures for the native hold sheet, including interactive commands.
    @MainActor
    final class BatteryHoldPreviewAPI: MobileDashboardDataAPI, MobileBatteryHoldDataAPI {
        enum Mode { case idle, ambiguous, active, monitoring, notice }
        private let mode: Mode
        private let dashboard = DashboardPreviewAPI(mode: .normal)
        private var response: BatteryHoldResponse

        init(mode: Mode) {
            self.mode = mode
            let now = Date.now
            let hold = BatteryHold(
                id: 1, siteID: "preview-home", status: mode == .notice ? .cancelled : .active,
                mode: mode == .monitoring ? .auto : .timer, originalReserve: 20, targetReserve: 80,
                createdAt: now.addingTimeInterval(-3600), safetyExpiresAt: now.addingTimeInterval(3 * 3600),
                cancelledObservedReserve: mode == .notice ? 45 : nil,
                monitoring: mode == .monitoring ? .init(phase: .loadRunning, checkedAt: now.addingTimeInterval(-60),
                                                        nextCheckAt: now.addingTimeInterval(8 * 60),
                                                        sampledAt: now.addingTimeInterval(-5 * 60),
                                                        estimatedLoadW: 9000) : nil
            )
            response = .init(hold: (mode == .active || mode == .monitoring) ? hold : nil,
                             notice: mode == .notice ? hold : nil)
        }

        func fetchLivePower(siteID: String) async throws -> MobileLivePowerResponse {
            let power = try await dashboard.fetchLivePower(siteID: siteID)
            guard mode == .ambiguous else { return power }
            return MobileLivePowerResponse(
                version: power.version,
                siteID: power.siteID,
                live: power.live,
                stateOfCharge: 90,
                sources: power.sources
            )
        }

        func refreshToday(
            siteID: String,
            request: SiteTodayRefreshRequest
        ) async throws -> SiteTodayRefreshResponse {
            try await dashboard.refreshToday(siteID: siteID, request: request)
        }

        func fetchBill(siteID: String) async throws -> MobileBillResponse {
            try await dashboard.fetchBill(siteID: siteID)
        }
        func fetchBatteryHold(siteID: String) async throws -> BatteryHoldResponse { response }

        func sendBatteryHoldCommand(siteID: String,
                                    command: BatteryHoldCommand) async throws -> BatteryHoldCommandResult {
            switch command {
            case .park(let choice):
                let now = Date.now
                let hold = BatteryHold(
                    id: 2, siteID: siteID, status: .active, mode: choice.mode,
                    originalReserve: 20, targetReserve: mode == .ambiguous ? (choice.reserveChoice ?? 100) : 72,
                    createdAt: now,
                    safetyExpiresAt: now.addingTimeInterval(
                        Double(choice.mode == .timer ? choice.durationHours : 8) * 3600),
                    cancelledObservedReserve: nil
                )
                response = .init(hold: hold, notice: response.notice)
                return .init(status: .succeeded, hold: hold, current: nil)
            case .restore: response = .init(hold: nil, notice: response.notice)
            case .dismiss: response = .init(hold: response.hold, notice: nil)
            }
            return .init(status: .succeeded, hold: nil, current: nil)
        }
    }
#endif
