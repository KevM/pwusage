import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// What the page shows (loading, answer or blocked), which details it opens, and the sheet bookkeeping.
struct SmartShiftPageContentTests {
    typealias Menu = SmartShiftTitleMenuTests
    typealias Base = SmartShiftPresentationTests

    static let saved = EvPlanSnapshot(
        forecast: EvPlanFixtures.forecast(vehicles: [Menu.planned]), trips: [], savedAt: Base.now)

    static func priced(
        _ job: LoadProfile = Menu.car, state: EvForecastState, blocked: Bool = false, staleBalance: Bool = false
    ) -> SmartShiftPricedJob {
        var pricing = Menu.pricing(state: state, blocked: blocked ? [job.id] : [])
        if staleBalance {
            pricing = SmartShiftJobPricing(
                evaluate: { _ in SmartShiftEvaluation(
                    result: .init(comparison: nil, unavailableReason: .staleBalance), forecast: .ready) },
                screen: pricing.screen, refreshUnavailable: false, forecastState: state, now: Base.now)
        }
        return pricing.price(job)
    }

    static func content(_ priced: SmartShiftPricedJob, settled: Bool = true, billUnavailable: Bool = false)
        -> SmartShiftPageContent {
        SmartShiftPageContent.resolve(priced, refreshSettled: settled, billUnavailable: billUnavailable)
    }

    // MARK: - Which content shows

    @Test func aUsableSavedPlanShowsAtOnceWhileTheEstimateIsStaleAndRefreshIsUnsettled() {
        let priced = Self.priced(state: .waiting(saved: Self.saved), staleBalance: true)
        guard case .answer = Self.content(priced, settled: false) else {
            Issue.record("expected the saved plan's answer")
            return
        }
    }

    @Test func aStaleEstimateWaitsForTheRefreshToSettle() {
        let priced = Self.priced(Menu.pump, state: .unsupported, staleBalance: true)
        #expect(Self.content(priced, settled: false) == .loading)
        guard case .blocked = Self.content(priced, settled: true) else {
            Issue.record("expected a blocked page once settled")
            return
        }
    }

    @Test func aWaitingCarNeverShowsItsEstimate() {
        let priced = Self.priced(state: .waiting(saved: nil))
        #expect(priced.source == .waiting)
        #expect(Self.content(priced) == .loading)
        #expect(Self.content(priced, settled: false) == .loading)
    }

    @Test func anEstimateWithAnAnswerShows() {
        guard case .answer = Self.content(Self.priced(Menu.pump, state: .unsupported)) else {
            Issue.record("expected an answer")
            return
        }
    }

    @Test func anEstimateThatCannotCompareIsBlocked() {
        guard case let .blocked(answer) = Self.content(Self.priced(Menu.pump, state: .unsupported, blocked: true))
        else {
            Issue.record("expected blocked")
            return
        }
        #expect(answer.headline == SmartShiftAnswer.cannotCompareHeadline)
    }

    @Test func staleObservationsWaitOnlyForAnUnsettledRefresh() {
        func waits(_ reason: LoadTimingForecastEstimator.UnavailableReason?, settled: Bool, billDown: Bool) -> Bool {
            SmartShiftPageContent.waitsForFreshObservations(
                unavailableReason: reason, refreshSettled: settled, billUnavailable: billDown)
        }
        #expect(waits(.staleBalance, settled: false, billDown: false))
        #expect(!waits(.staleBalance, settled: true, billDown: false))
        #expect(!waits(.staleBalance, settled: false, billDown: true))
        #expect(!waits(nil, settled: false, billDown: false))
        #expect(!waits(.missingTariff, settled: false, billDown: false))
    }

    // MARK: - Which details open

    @Test func detailsFollowTheAnswersSource() {
        #expect(SmartShiftDetailsKind.resolve(plan: Menu.planned, hasVerdict: true) == .plan(Menu.planned))
        #expect(SmartShiftDetailsKind.resolve(plan: nil, hasVerdict: true) == .estimate)
        #expect(SmartShiftDetailsKind.resolve(plan: nil, hasVerdict: false) == .dataOnly)
    }

    // MARK: - Sheet bookkeeping

    @Test func solarSettingsOpenOnceAfterTheDetailsSheetAsked() {
        var handoff = SmartShiftSheetHandoff()
        let beforeAsking = handoff.take()
        handoff.request()
        let afterAsking = handoff.take()
        let again = handoff.take()
        #expect(!beforeAsking)
        #expect(afterAsking)
        #expect(!again)
    }

    @Test func aCarSheetClosesWhenItsCarIsDeletedAndStaysWhenAnotherJobChanges() {
        let target = SmartShiftCarSheetTarget(id: "car", shownCharge: 40)
        #expect(target.staying(jobIDs: ["pump", "car"]) == target)
        #expect(target.staying(jobIDs: ["car"]) == target)
        #expect(target.staying(jobIDs: ["pump"]) == nil)
        #expect(target.staying(jobIDs: []) == nil)
    }
}

/// Whose answer the bar shows: a card that goes away after another took over must not clear the new one.
struct SmartShiftBarAnswerTests {
    @Test func theNewCardsAnswerSurvivesTheOldCardDisappearingLate() {
        var bar = SmartShiftBarAnswer()
        bar.show("Plug in at 7:00 PM", for: "car")
        bar.show("Start now", for: "pump")
        let releasedCar = bar.release(for: "car")
        #expect(!releasedCar)
        #expect(bar.headline == "Start now")
        #expect(bar.ownerJobID == "pump")
    }

    @Test func theOldCardClearsItselfWhenItGoesFirst() {
        var bar = SmartShiftBarAnswer()
        bar.show("Plug in at 7:00 PM", for: "car")
        let releasedCar = bar.release(for: "car")
        #expect(releasedCar)
        #expect(bar.headline == nil)
        bar.show("Start now", for: "pump")
        #expect(bar.headline == "Start now")
    }

    @Test func aMeasuredHeroTakesOverBeforeItsHeadlineArrives() {
        var bar = SmartShiftBarAnswer()
        bar.show("Plug in at 7:00 PM", for: "car")
        bar.claim(for: "pump")
        #expect(bar.headline == nil, "the old job's words must not label the new job")
        let releasedCar = bar.release(for: "car")
        #expect(!releasedCar)
        #expect(bar.ownerJobID == "pump")
        bar.claim(for: "pump")
        bar.show("Start now", for: "pump")
        bar.claim(for: "pump")
        #expect(bar.headline == "Start now")
    }

    @Test func releasingForAJobThatOwnsNothingChangesNothing() {
        var bar = SmartShiftBarAnswer()
        let releasedCar = bar.release(for: "car")
        #expect(!releasedCar)
        #expect(bar == SmartShiftBarAnswer())
    }
}

/// A reminder's link to a car that arrives before the jobs load.
struct SmartShiftReminderLinkTests {
    typealias Link = SmartShiftReminderLink

    @Test func aKnownJobIsSelected() {
        #expect(Link.action(jobID: "car", jobIDs: ["pump", "car"], loadState: .loaded) == .select)
        #expect(Link.action(jobID: "car", jobIDs: ["car"], loadState: .showingCached) == .select)
    }

    @Test func theLinkWaitsWhileJobsHaveNotLoaded() {
        #expect(Link.action(jobID: "car", jobIDs: [], loadState: .loading) == .wait)
        #expect(Link.action(jobID: "car", jobIDs: [], loadState: .failed) == .wait)
        #expect(Link.action(jobID: "car", jobIDs: ["pump"], loadState: .showingCached) == .wait)
    }

    @Test func aJobThatIsNotThereAfterLoadingDropsTheLink() {
        #expect(Link.action(jobID: "car", jobIDs: ["pump"], loadState: .loaded) == .drop)
        #expect(Link.action(jobID: "car", jobIDs: [], loadState: .loaded) == .drop)
    }
}
