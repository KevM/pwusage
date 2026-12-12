import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension DashboardCoordinatorTests {
    @Test("Initial foreground load and exact sixty minute request counts")
    func initialForegroundLoadAndExactSixtyMinuteRequestCounts() async throws {
        let clock = DashboardTestClock()
        let api = DashboardAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)

        coordinator.scenePhaseChanged(isActive: true)
        await coordinator.refreshDue()
        #expect(api.powerSiteIDs == ["site-1"])
        #expect(api.todaySiteIDs == ["site-1"])
        #expect(api.billSiteIDs == ["site-1"])

        for _ in 1 ..< 60 {
            clock.advance(minutes: 1)
            await coordinator.refreshDue()
        }

        #expect(api.powerSiteIDs.count == 60, "Power is fetched every minute in [0,60m).")
        #expect(api.todaySiteIDs.count == 2, "Today is fetched at t=0,30 in [0,60m).")
        #expect(api.billSiteIDs.count == 2, "Bill is fetched at t=0,30 in [0,60m).")
    }

    @Test("A clock moved backwards does not stall the poll")
    func backwardsClockDoesNotStallThePoll() async {
        let clock = DashboardTestClock()
        let api = DashboardAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)
        coordinator.isForeground = true
        await coordinator.refreshAll(trigger: .scheduled)
        #expect(api.todaySiteIDs == ["site-1"])

        // The user's clock jumps back an hour. Cadence is monotonic, so the jump
        // neither triggers a poll nor resets the retry window.
        clock.advanceWallClock(minutes: -60)
        await coordinator.refreshDue()
        #expect(api.todaySiteIDs == ["site-1"])

        // A forwards jump cannot make a poll due early either.
        clock.advanceWallClock(minutes: 120)
        await coordinator.refreshDue()
        #expect(api.todaySiteIDs == ["site-1"])

        // Real elapsed time still makes the next poll due.
        clock.advance(minutes: 30)
        await coordinator.refreshDue()
        #expect(api.todaySiteIDs == ["site-1", "site-1"])
    }

    @Test("A transport cancellation the app did not cause is a real failure")
    func transportCancellationWithoutOurCancellationMarksTheEndpointUnavailable() async {
        let clock = DashboardTestClock()
        let api = DashboardAPISpy()
        api.todayError = URLError(.cancelled)
        api.billError = URLError(.cancelled)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)

        await coordinator.refreshAll(trigger: .userGesture)

        #expect(coordinator.today.isUnavailable)
        #expect(coordinator.bill.isUnavailable)
        #expect(coordinator.today.cadence.lastAttempt == clock.monotonicNow)
        #expect(coordinator.bill.cadence.lastAttempt == clock.monotonicNow)
    }

    @Test("A request cancelled by the app is ignored whatever error it returns")
    func appCancellationIgnoresAnUnrelatedFailure() async {
        let clock = DashboardTestClock()
        let api = DashboardAPISpy()
        api.holdToday = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)

        let refresh = Task { await coordinator.refreshAll(trigger: .userGesture) }
        await api.waitUntilTodayRequestStarts()
        coordinator.todayTask?.cancel()
        api.failPendingRequests(PWUsageAPIError.recoverableServerError(statusCode: 500))
        await refresh.value

        #expect(!coordinator.today.isUnavailable)
        #expect(coordinator.today.cadence.lastAttempt == nil, "An abandoned request must not record an attempt.")
    }

    @Test("A cancelled waiter still recalculates a bill that followed today from stale history")
    func cancelledWaiterStillRecalculatesStaleBill() async throws {
        let clock = DashboardTestClock()
        let api = DashboardAPISpy()
        api.todayStatus = .changed
        api.holdToday = true
        api.holdBill = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)
        coordinator.isForeground = true

        let waiting = Task { await coordinator.refreshAll(trigger: .scheduled) }
        await api.waitUntilTodayRequestStarts()
        // A bill that starts while today is still importing history is stale. A screen would wait
        // for today, but a billing day change starts the bill at once.
        let appearance = Task { await coordinator.refreshBill(trigger: .automaticRecovery) }
        await api.waitUntilBillRequestStarts()
        #expect(api.billSiteIDs.count == 1)

        // Let the waiting refresh finish its today leg and block on that bill,
        // then cancel it while the stale bill is still in flight.
        api.resumeTodayRequests()
        try await eventually { coordinator.today.response != nil }
        await Task.yield()
        waiting.cancel()
        api.resumeBillRequests()
        await waiting.value
        await appearance.value

        #expect(api.billSiteIDs.count == 2, "The cancelled waiter must still request the recalculation.")
        #expect(!coordinator.refreshSettled, "An aborted refresh must not settle the dashboard.")
    }

    @Test("Cadence starts when the request finishes, not when it starts")
    func cadenceStartsWhenTheRequestFinishes() async {
        let clock = DashboardTestClock()
        let api = DashboardAPISpy()
        api.holdToday = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)
        coordinator.isForeground = true

        let first = Task { await coordinator.refreshAll(trigger: .scheduled) }
        await api.waitUntilTodayRequestStarts()
        clock.advance(minutes: 4)
        api.resumeRequests()
        await first.value
        #expect(api.todaySiteIDs.count == 1)

        clock.advance(minutes: 20)
        await coordinator.refreshDue()
        #expect(api.todaySiteIDs.count == 1, "Only twenty minutes have elapsed since the request completed.")

        clock.advance(minutes: 10)
        await coordinator.refreshDue()
        #expect(api.todaySiteIDs.count == 2)
    }

    @Test("Background suspends polling and foreground return makes one due request")
    func backgroundSuspendsPollingAndForegroundReturnMakesOneDueRequest() async {
        let clock = DashboardTestClock()
        let api = DashboardAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock,
                                               timerInterval: .seconds(3_600))
        coordinator.scenePhaseChanged(isActive: true)
        await coordinator.refreshDue()
        #expect(coordinator.pollingTimerIsActive)
        coordinator.scenePhaseChanged(isActive: false)
        #expect(!coordinator.pollingTimerIsActive)

        clock.advance(minutes: 60)
        await coordinator.refreshDue()
        #expect(api.todaySiteIDs.count == 1)
        #expect(api.billSiteIDs.count == 1)

        coordinator.scenePhaseChanged(isActive: true)
        await coordinator.refreshDue()
        #expect(coordinator.pollingTimerIsActive)
        #expect(api.todaySiteIDs.count == 2,
                "Returning after missed intervals performs one refresh, not catch-up calls.")
        #expect(api.billSiteIDs.count == 2)
    }

    @Test("Duplicate scene and timer events do not fetch before endpoint is due")
    func duplicateSceneAndTimerEventsDoNotFetchBeforeEndpointIsDue() async {
        let clock = DashboardTestClock()
        let api = DashboardAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        await coordinator.refreshDue()
        coordinator.scenePhaseChanged(isActive: true)
        await coordinator.refreshDue()
        await coordinator.refreshDue()

        #expect(api.todaySiteIDs.count == 1)
        #expect(api.billSiteIDs.count == 1)
    }

    @Test("In-flight refreshes are deduplicated")
    func inFlightRefreshesAreDeduplicated() async {
        let api = DashboardAPISpy()
        api.holdToday = true
        api.holdBill = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api,
                                               now: { Date(timeIntervalSince1970: 0) },
                                               timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)

        let first = Task { await coordinator.refreshDue() }
        await api.waitUntilTodayRequestStarts()
        let second = Task { await coordinator.refreshDue() }
        await Task.yield()
        #expect(api.todaySiteIDs.count == 1)
        #expect(api.billSiteIDs.isEmpty)

        api.resumeRequests()
        await first.value
        await second.value
        #expect(api.billSiteIDs.count == 1)
    }

    @Test("Bill waits for today request so it can see refreshed energy history")
    func billWaitsForLiveRequestSoItCanSeeRefreshedEnergyHistory() async {
        let api = DashboardAPISpy()
        api.holdToday = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, now: Date.init, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)

        let first = Task { await coordinator.refreshDue() }
        await api.waitUntilTodayRequestStarts()

        #expect(api.todaySiteIDs.count == 1)
        #expect(api.billSiteIDs.isEmpty)

        api.resumeRequests()
        await first.value
        #expect(api.billSiteIDs.count == 1)
    }

    @Test("A bill fetched while today was still importing history is recalculated once after today")
    func billFetchedDuringLiveWaitIsRecalculatedAfterLive() async {
        let clock = DashboardTestClock()
        let api = DashboardAPISpy()
        api.todayStatus = .changed
        api.holdToday = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)
        // Both the scene-phase refresh and this one wait on the same today request.
        coordinator.scenePhaseChanged(isActive: true)
        let waiting = Task { await coordinator.refreshDue() }
        await api.waitUntilTodayRequestStarts()

        // A billing day change fetches the bill before today has imported history.
        clock.advance(minutes: 1)
        await coordinator.refreshBill(trigger: .automaticRecovery)
        #expect(api.billSiteIDs.count == 1)

        api.resumeRequests()
        await waiting.value
        await coordinator.refreshDue()

        #expect(api.todaySiteIDs.count == 1)
        #expect(api.billSiteIDs.count == 2, "Exactly one bill follows today, however many refreshes waited on it.")
    }

    @Test("A bill still in flight when today finishes is recalculated once after it")
    func billInFlightWhenLiveFinishesIsRecalculatedAfterIt() async {
        let clock = DashboardTestClock()
        let api = DashboardAPISpy()
        api.todayStatus = .changed
        api.holdToday = true
        api.holdBill = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        let waiting = Task { await coordinator.refreshDue() }
        await api.waitUntilTodayRequestStarts()

        clock.advance(minutes: 1)
        let appearance = Task { await coordinator.refreshBill(trigger: .automaticRecovery) }
        await api.waitUntilBillRequestStarts()

        api.resumeRequests()
        await waiting.value
        await appearance.value
        await coordinator.refreshDue()

        #expect(api.todaySiteIDs.count == 1)
        #expect(api.billSiteIDs.count == 2)
    }

    @Test("Site switch resets cadence and ignores old site response")
    func siteSwitchResetsCadenceAndIgnoresOldSiteResponse() async {
        let clock = DashboardTestClock()
        let api = DashboardAPISpy()
        api.holdToday = true
        api.holdBill = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        let first = Task { await coordinator.refreshDue() }
        await api.waitUntilTodayRequestStarts()

        coordinator.selectSite("site-2")
        await Task.yield()
        api.resumeRequests()
        await first.value
        await coordinator.refreshDue()

        #expect(api.todaySiteIDs == ["site-1", "site-2"])
        #expect(api.billSiteIDs == ["site-2"])
        #expect(coordinator.selectedSiteID == "site-2")
        #expect(coordinator.today.response?.day != nil)
        #expect(coordinator.bill.response?.site.id == "site-2")
    }

    @Test("Unauthorized stops polling and signals sign-in")
    func unauthorizedStopsPollingAndSignalsSignIn() async {
        let api = DashboardAPISpy()
        api.todayError = PWUsageAPIError.signInRequired
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api,
                                               now: { Date(timeIntervalSince1970: 0) },
                                               timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        await coordinator.refreshDue()

        #expect(coordinator.requiresSignIn)
        #expect(!coordinator.isForeground)
        #expect(coordinator.today.cadence.lastAttempt != nil)
        #expect(coordinator.today.lastSuccess == nil)
        let todayRequestsAfterUnauthorized = api.todaySiteIDs.count
        let billRequestsAfterUnauthorized = api.billSiteIDs.count

        await coordinator.refreshDue()
        #expect(api.todaySiteIDs.count == todayRequestsAfterUnauthorized)
        #expect(api.billSiteIDs.count == billRequestsAfterUnauthorized)

        api.todayError = nil
        coordinator.authenticationRestored()
        await coordinator.refreshDue()
        #expect(!coordinator.requiresSignIn)
        #expect(api.todaySiteIDs.count == todayRequestsAfterUnauthorized + 1)
    }

    @Test("Server failure keeps stale response and separates attempt from success")
    func serverFailureKeepsStaleResponseAndSeparatesAttemptFromSuccess() async {
        let clock = DashboardTestClock()
        let api = DashboardAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        await coordinator.refreshDue()
        let priorToday = coordinator.today.response
        let priorSuccess = coordinator.today.lastSuccess
        #expect(priorToday != nil)
        #expect(priorSuccess != nil)

        api.todayError = PWUsageAPIError.recoverableServerError(statusCode: 503)
        clock.advance(minutes: 30)
        await coordinator.refreshDue()

        #expect(coordinator.today.response == priorToday)
        #expect(coordinator.today.lastSuccess == priorSuccess)
        #expect(coordinator.today.cadence.lastAttempt == clock.monotonicNow)
        #expect(coordinator.today.isUnavailable)
        #expect(api.todaySiteIDs.count == 2)

        api.todayError = URLError(.notConnectedToInternet)
        clock.advance(minutes: 30)
        await coordinator.refreshDue()
        #expect(api.todaySiteIDs.count == 3)
        #expect(coordinator.today.response == priorToday)
        #expect(coordinator.today.lastSuccess == priorSuccess)
        #expect(coordinator.today.isUnavailable)

        await coordinator.refreshDue()
        #expect(api.todaySiteIDs.count == 3, "A failed attempt still anchors cadence to prevent rapid retries.")
    }

    @Test("Regression pin: a released coordinator is deallocated, so its deinit backstop runs")
    func releasedCoordinatorIsDeallocated() async throws {
        let api = DashboardAPISpy()
        var coordinator: DashboardCoordinator? = DashboardCoordinator(
            siteID: "site-1", api: api, now: { Date(timeIntervalSince1970: 0) },
            timerInterval: .seconds(3_600)
        )
        coordinator?.scenePhaseChanged(isActive: true)
        #expect(coordinator?.pollingTimerIsActive == true)
        // Keeps `[weak self]` in the timer loop so `deinit` remains reachable.
        weak let released = coordinator
        coordinator = nil
        for _ in 0 ..< 200 where released != nil {
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(released == nil, "The polling timer must not keep the coordinator alive.")
    }

    @Test("Tearing down the coordinator discards a today response that is still in flight")
    func teardownDiscardsInFlightLiveResponse() async throws {
        let api = DashboardAPISpy()
        api.holdToday = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api,
                                               now: { Date(timeIntervalSince1970: 0) },
                                               timerInterval: .milliseconds(20))
        coordinator.scenePhaseChanged(isActive: true)
        let tick = Task { await coordinator.refreshDue() }
        await api.waitUntilTodayRequestStarts()
        coordinator.authenticationInvalidated()
        coordinator.scenePhaseChanged(isActive: false)
        api.resumeRequests()
        await tick.value
        #expect(coordinator.today.response == nil)
        #expect(coordinator.today.lastSuccess == nil)
    }
}
