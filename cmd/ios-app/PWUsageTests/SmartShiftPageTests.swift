import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// The shared Smart Shift page's rules that don't need a screen: the width split, which notice wins,
/// the detected-charge words, the battery line and the trips rows.
struct SmartShiftPageTests {
    // MARK: - Width

    @Test func splitsAtSixHundredFortyPoints() {
        #expect(SmartShiftPageLayout.usesTwoColumns(width: 640, isAccessibilitySize: false))
        #expect(SmartShiftPageLayout.usesTwoColumns(width: 900, isAccessibilitySize: false))
        #expect(!SmartShiftPageLayout.usesTwoColumns(width: 639.9, isAccessibilitySize: false))
        #expect(!SmartShiftPageLayout.usesTwoColumns(width: 390, isAccessibilitySize: false))
    }

    @Test func neverSplitsAtAccessibilitySizes() {
        #expect(!SmartShiftPageLayout.usesTwoColumns(width: 1000, isAccessibilitySize: true))
        #expect(!SmartShiftPageLayout.usesTwoColumns(width: 640, isAccessibilitySize: true))
    }

    // MARK: - Out of date

    @Test func aFailedRequestIsOutOfDateWhateverIsSaved() {
        let saved = EvPlanSnapshot(forecast: EvPlanFixtures.forecast(), trips: [], savedAt: Date())
        #expect(SmartShiftNotice.isOutOfDate(state: .failed(saved: saved), refreshFailed: true))
        #expect(SmartShiftNotice.isOutOfDate(state: .failed(saved: nil), refreshFailed: true))
    }

    @Test func aLoadedPlanIsOutOfDateOnlyWhenALaterRefreshFailed() {
        let loaded = EvForecastState.loaded(EvPlanFixtures.forecast())
        #expect(!SmartShiftNotice.isOutOfDate(state: loaded, refreshFailed: false))
        #expect(SmartShiftNotice.isOutOfDate(state: loaded, refreshFailed: true))
    }

    @Test func waitingAndUnsupportedAreNeverOutOfDate() {
        #expect(!SmartShiftNotice.isOutOfDate(state: .waiting(saved: nil), refreshFailed: true))
        #expect(!SmartShiftNotice.isOutOfDate(state: .unsupported, refreshFailed: true))
    }

    // MARK: - Notices

    static func detected(candidates: [EvDetectedChargeCandidate]) -> EvDetectedChargePrompt {
        EvDetectedChargePrompt(
            vehicleJobId: "ioniq", vehicleName: "Ioniq 5", addedWallKwh: 20, estimatedSocPct: 78.4,
            chargeEndedAt: "2026-12-17T18:00:00Z", candidates: candidates)
    }

    static let ioniq = EvDetectedChargeCandidate(vehicleJobId: "ioniq", vehicleName: "Ioniq 5", estimatedSocPct: 78.4)
    static let model3 = EvDetectedChargeCandidate(vehicleJobId: "m3", vehicleName: "Model 3", estimatedSocPct: 62.6)

    @Test func outOfDateComesFirst() {
        let prompt = Self.detected(candidates: [Self.ioniq])
        #expect(SmartShiftNotice.first(isOutOfDate: true, calendarProblem: "Sign in again", detected: prompt)
            == .outOfDate)
    }

    @Test func calendarProblemBeatsDetectedCharge() {
        let prompt = Self.detected(candidates: [Self.ioniq])
        #expect(SmartShiftNotice.first(isOutOfDate: false, calendarProblem: "Sign in again", detected: prompt)
            == .calendarProblem("Sign in again"))
    }

    @Test func detectedChargeShowsWhenNothingElseDoes() {
        let prompt = Self.detected(candidates: [Self.ioniq])
        #expect(SmartShiftNotice.first(isOutOfDate: false, calendarProblem: nil, detected: prompt)
            == .detectedCharge(prompt))
    }

    @Test func noNoticeWhenNothingApplies() {
        #expect(SmartShiftNotice.first(isOutOfDate: false, calendarProblem: nil, detected: nil) == nil)
    }

    @Test func detectedChargeAsksAboutOneCar() {
        let copy = SmartShiftNotice.detectedChargeCopy(Self.detected(candidates: [Self.ioniq]))
        #expect(copy.title == "Did you just charge your Ioniq 5?")
        #expect(copy.choices.map(\.label) == ["Yes, about 78%"])
        #expect(copy.choices.map(\.candidate.vehicleJobId) == ["ioniq"])
        #expect(copy.dismissLabel == "No")
    }

    @Test func detectedChargeAsksWhichOfTwoCars() {
        let copy = SmartShiftNotice.detectedChargeCopy(Self.detected(candidates: [Self.ioniq, Self.model3]))
        #expect(copy.title == "Which car did you just charge?")
        #expect(copy.choices.map(\.label) == ["Ioniq 5, about 78%", "Model 3, about 63%"])
        #expect(copy.dismissLabel == "Neither")
    }

    @Test func detectedChargeWithoutCandidatesFallsBackToThePromptsCar() {
        let copy = SmartShiftNotice.detectedChargeCopy(Self.detected(candidates: []))
        #expect(copy.title == "Did you just charge your Ioniq 5?")
        #expect(copy.choices.map(\.label) == ["Yes, about 78%"])
        #expect(copy.choices.first?.candidate.vehicleJobId == "ioniq")
    }

    // MARK: - Battery

    static func car(level: Double = 70, target: Double = 80) -> LoadProfile {
        LoadProfile(
            id: "ioniq", name: "Ioniq 5", kind: .car, energyKwh: 30, durationHours: 6,
            carSettings: CarLoadSettings(
                capacityKwh: 77, initialStateOfCharge: level, targetStateOfCharge: target, chargingLevel: .level2))
    }

    static func plan(soc: Double = 64.2, source: String = "estimate", target: Double = 85) -> EvVehicleChargePlan {
        EvVehicleChargePlan(
            vehicleJobId: "ioniq", vehicleName: "Ioniq 5", capacityKwh: 77, targetStateOfCharge: target,
            comfortFloorPct: 20,
            estimatedSoc: EvVehicleCurrentSoc(
                socPct: soc, source: source, confidence: "high", recordedAt: "2026-12-17T18:00:00Z"),
            status: "ok", total10DayWallKwh: 40, coveredDays: 10, dailyTotals: [])
    }

    @Test func batteryShowsTheServersEstimateWithAbout() throws {
        let level = try #require(SmartShiftBatteryLevel(profile: Self.car(), plan: Self.plan()))
        #expect(level.title == "Battery now: about 64%")
        // The target is the owner's saved one, even when the plan was made with another.
        #expect(level.targetLine == "Charges to 80%")
        #expect(level.isEstimate)
    }

    @Test func batteryDropsAboutWhenTheOwnerEnteredTheLevel() throws {
        let level = try #require(SmartShiftBatteryLevel(profile: Self.car(), plan: Self.plan(source: "manual")))
        #expect(level.title == "Battery now: 64%")
        #expect(!level.isEstimate)
    }

    @Test(arguments: [
        (79.4, "Charges to 80%"), (79.6, "At your 80% target"), (80, "At your 80% target"),
        (90, "Above your 80% target")
    ])
    func batterySaysWhenTheCarIsAtItsTarget(level: Double, line: String) throws {
        let battery = try #require(SmartShiftBatteryLevel(profile: Self.car(level: level), plan: nil))
        #expect(battery.targetLine == line)
    }

    @Test func batteryWithoutAPlanUsesTheSavedLevelWithoutAbout() throws {
        let level = try #require(SmartShiftBatteryLevel(profile: Self.car(level: 70, target: 80), plan: nil))
        #expect(level.title == "Battery now: 70%")
        #expect(level.targetLine == "Charges to 80%")
        #expect(level.percent == 70)
        #expect(level.target == 80)
    }

    @Test func batteryIsMissingForAJobThatIsNotACar() {
        let dishwasher = LoadProfile(id: "dw", name: "Dishwasher", kind: .appliance, energyKwh: 1.2, durationHours: 2)
        #expect(SmartShiftBatteryLevel(profile: dishwasher, plan: nil) == nil)
    }

    @Test func batteryClampsToAFullRange() throws {
        let level = try #require(SmartShiftBatteryLevel(profile: Self.car(level: 130), plan: nil))
        #expect(level.percent == 100)
    }

    // MARK: - Trips

    @Test func seeAllRowCountsPlannedTrips() {
        #expect(SmartShiftTripsCopy.seeAll(plannedCount: 7) == "See all 7 trips")
        #expect(SmartShiftTripsCopy.seeAll(plannedCount: 1) == "See all trips")
        #expect(SmartShiftTripsCopy.seeAll(plannedCount: 0) == "See all trips")
    }

    @Test func unlocatedLineAgreesWithTheCount() {
        #expect(SmartShiftTripsCopy.unlocated(count: 1) == "1 trip has no location we could find")
        #expect(SmartShiftTripsCopy.unlocated(count: 2) == "2 trips have no location we could find")
        #expect(SmartShiftTripsCopy.unlocated(count: 0) == nil)
    }
}
