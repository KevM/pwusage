import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension DashboardCoordinatorTests {
    @Test("A user-gesture refreshAll bypasses interval checks and fetches both today and bill")
    func userGestureRefreshAllBypassesIntervalChecksAndFetchesBoth() async {
        let clock = DashboardTestClock()
        let api = DashboardAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        await coordinator.refreshDue()
        #expect(api.todaySiteIDs == ["site-1"])
        #expect(api.billSiteIDs == ["site-1"])

        // Advance by only 1 minute (neither today 30m nor bill 30m is due)
        clock.advance(minutes: 1)
        await coordinator.refreshAll(trigger: .userGesture)

        #expect(api.todaySiteIDs == ["site-1", "site-1"])
        #expect(api.billSiteIDs == ["site-1", "site-1"])
        #expect(api.todayRequests.map(\.mode) == [.automatic, .force])
    }

    @Test("A pull during an unforced today request still sends its own forced request")
    func pullDuringUnforcedLiveRequestSendsForcedRequest() async throws {
        let api = DashboardAPISpy()
        api.holdToday = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, now: Date.init, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)

        let poll = Task { await coordinator.refreshDue() }
        await api.waitUntilTodayRequestStarts()
        let pull = Task { await coordinator.refreshAll(trigger: .userGesture) }
        try await eventually { coordinator.manualRefreshCount == 1 }
        #expect(api.todayRequests.map(\.mode) == [.automatic], "The pull waits for the running request first.")

        api.resumeRequests()
        await poll.value
        await pull.value

        #expect(api.todayRequests.map(\.mode) == [.automatic, .force])
    }

    @Test("A second pull joins a forced today request already running")
    func pullDuringForcedLiveRequestJoinsIt() async throws {
        let api = DashboardAPISpy()
        api.holdToday = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, now: Date.init, timerInterval: nil)

        let first = Task { await coordinator.refreshAll(trigger: .userGesture) }
        await api.waitUntilTodayRequestStarts()
        let second = Task { await coordinator.refreshAll(trigger: .userGesture) }
        // refreshAll does not suspend between counting this pull and waiting on the
        // running request, so the test can only observe the count once it has joined.
        try await eventually { coordinator.manualRefreshCount == 2 }
        api.resumeRequests()
        await first.value
        await second.value

        #expect(api.todayRequests.map(\.mode) == [.force], "Both pulls share one forced request.")
    }

    @Test("Pulls waiting on a poll never send two forced requests at once")
    func pullsWaitingOnPollShareForcedRequest() async throws {
        let api = DashboardAPISpy()
        api.holdToday = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, now: Date.init, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        await api.waitUntilTodayRequestStarts()

        let first = Task { await coordinator.refreshAll(trigger: .userGesture) }
        let second = Task { await coordinator.refreshAll(trigger: .userGesture) }
        try await eventually {
            coordinator.manualRefreshCount == 2 && api.todayRequests.map(\.mode) == [.automatic]
        }

        // Only the poll is released. The forced request stays held because each pull
        // wakes independently: once that request finishes, a pull still waking may
        // legitimately send a new one, so the count is only meaningful while it runs.
        api.resumeHeldTodayRequests()
        try await eventually { api.todayRequests.map(\.mode) == [.automatic, .force] }
        try await staysTrue { api.todayRequests.map(\.mode) == [.automatic, .force] }

        api.resumeRequests()
        await first.value
        await second.value
    }

    @Test("Automatic recovery skips the today cadence without forcing a history import")
    func automaticRecoverySkipsCadenceWithoutForcingImport() async {
        let clock = DashboardTestClock()
        let api = DashboardAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        await coordinator.refreshDue()

        clock.advance(minutes: 1)
        await coordinator.refreshAll(trigger: .automaticRecovery)

        #expect(api.todayRequests.map(\.mode) == [.automatic, .automatic])
    }

    @Test("A Bill pull imports history, then recalculates the bill from it")
    func billPullImportsHistoryWithoutWaitingToShowABill() async throws {
        let api = DashboardAPISpy()
        api.holdToday = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, now: Date.init, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        // The poll and the pull both wait on one live power request. Whichever resumes first
        // sends the next Today request, so start the pull only once the poll's is in flight.
        await api.waitUntilTodayRequestStarts()

        let pull = Task { await coordinator.billOutlookRefreshed() }
        try await eventually { api.billSiteIDs.count == 1 && api.todaySiteIDs.count == 1 }

        api.resumeHeldTodayRequests()
        try await eventually { api.todayRequests.map(\.mode) == [.automatic, .force] }
        api.todayStatus = .changed
        api.resumeRequests()
        await pull.value

        #expect(api.todayRequests.map(\.mode) == [.automatic, .force],
                "The scene's poll, then the pull's history import.")
        #expect(api.billSiteIDs.count == 2, "The bill must also follow the imported history.")
    }

    @Test("A user-gesture refreshBill bypasses interval checks and fetches only bill")
    func userGestureRefreshBillBypassesIntervalChecksAndFetchesOnlyBill() async {
        let clock = DashboardTestClock()
        let api = DashboardAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        await coordinator.refreshDue()
        #expect(api.todaySiteIDs == ["site-1"])
        #expect(api.billSiteIDs == ["site-1"])

        // Advance by only 1 minute
        clock.advance(minutes: 1)
        await coordinator.refreshBill(trigger: .userGesture)

        #expect(api.todaySiteIDs == ["site-1"])
        #expect(api.billSiteIDs == ["site-1", "site-1"])
    }

    @Test("refreshBill does not wait for in-flight today task")
    func refreshBillDoesNotWaitForInFlightLiveTask() async {
        let api = DashboardAPISpy()
        api.holdToday = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, now: Date.init, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)

        let todayCall = Task { await coordinator.refreshDue() }
        await api.waitUntilTodayRequestStarts()

        #expect(api.todaySiteIDs.count == 1)
        #expect(api.billSiteIDs.isEmpty)

        // refreshBill should execute immediately without waiting for today task to finish
        await coordinator.refreshBill(trigger: .userGesture)
        #expect(api.billSiteIDs.count == 1)

        api.resumeRequests()
        await todayCall.value
    }

    @Test("Concurrent refresh calls coalesce each endpoint while its request is in flight")
    func concurrentRefreshesCoalesceInFlightRequests() async throws {
        let api = DashboardAPISpy()
        api.holdToday = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api,
                                               now: { Date(timeIntervalSince1970: 0) },
                                               timerInterval: nil)

        let first = Task { await coordinator.refreshAll(trigger: .userGesture) }
        await api.waitUntilTodayRequestStarts()
        var second: Task<Void, Never>?
        await withCheckedContinuation { started in
            second = Task { @MainActor in
                started.resume()
                // The actor cannot resume the test until this reaches its
                // suspension on the held today request.
                await coordinator.refreshAll(trigger: .userGesture)
            }
        }
        let secondRefresh = try #require(second)
        try await eventually { api.powerSiteIDs.count == 2 && coordinator.powerTask == nil }
        #expect(api.todaySiteIDs.count == 1)
        #expect(api.billSiteIDs.isEmpty)
        // `powerTask` clears just before the second refresh resumes from it. Let that resumption
        // reach the held today request first: releasing it earlier lets the first refresh finish
        // and clear `todayTask`, so the second legitimately starts a fresh request.
        for _ in 0 ..< 20 { await Task.yield() }
        api.resumeRequests()
        await first.value
        await secondRefresh.value
        #expect(api.todaySiteIDs.count == 1)
        // Bill responses are immediate in this phase. A caller that reaches the
        // bill after it completes may legitimately start a new explicit refresh.

        let billAPI = DashboardAPISpy()
        billAPI.holdBill = true
        let billCoordinator = DashboardCoordinator(siteID: "site-1", api: billAPI, timerInterval: nil)
        let bill1 = Task { await billCoordinator.refreshBill(trigger: .userGesture) }
        await billAPI.waitUntilBillRequestStarts()
        var bill2: Task<Void, Never>?
        await withCheckedContinuation { started in
            bill2 = Task { @MainActor in
                started.resume()
                await billCoordinator.refreshBill(trigger: .userGesture)
            }
        }
        let secondBillRefresh = try #require(bill2)
        #expect(billAPI.billSiteIDs.count == 1)
        billAPI.resumeRequests()
        await bill1.value
        await secondBillRefresh.value
        #expect(billAPI.billSiteIDs.count == 1)
    }

    @Test("refreshAll and refreshBill early return when requiresSignIn is true")
    func refreshesEarlyReturnWhenRequiresSignIn() async {
        let api = DashboardAPISpy()
        api.todayError = PWUsageAPIError.signInRequired
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api,
                                               now: { Date(timeIntervalSince1970: 0) },
                                               timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        await coordinator.refreshDue()
        #expect(coordinator.requiresSignIn)

        let todayCount = api.todaySiteIDs.count
        let billCount = api.billSiteIDs.count

        await coordinator.refreshAll(trigger: .userGesture)
        await coordinator.refreshBill(trigger: .userGesture)

        #expect(api.todaySiteIDs.count == todayCount)
        #expect(api.billSiteIDs.count == billCount)
    }
}
