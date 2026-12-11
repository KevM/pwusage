@testable import PWUsage
import PWUsageCore
import Testing

extension SmartShiftPresentationTests {
    @Test("A car's action word comes from its kind, not its name")
    func renamedCarStillSaysCharge() throws {
        let oakridge = Self.oakridgeSunday()
        for name in ["Model Y", "Car", "Leaf"] {
            var car = oakridge.car
            car.name = name
            let breakdowns = SmartShiftPresentation.costBreakdowns(.init(
                comparison: oakridge.comparison, profile: car, timing: oakridge.timing, now: oakridge.now,
                billingCycleEnd: Self.at(480), currencyCode: "USD", timeZone: "UTC"))
            #expect(Self.normalized(try #require(breakdowns.first).title) == "Charge tomorrow at 4:30 PM")
            #expect(try #require(breakdowns.last).title == "Charge now")
        }
    }

    @Test("A renamed appliance does not use its name as an action word")
    func renamedApplianceStartsRatherThanQuotingItsName() throws {
        let oakridge = Self.oakridgeSunday()
        var dishes = oakridge.car
        dishes = LoadProfile(id: "dishwasher", name: "Dishwasher (garage)", kind: .appliance,
                             energyKwh: dishes.energyKwh, durationHours: dishes.durationHours, carSettings: nil)
        let breakdowns = SmartShiftPresentation.costBreakdowns(.init(
            comparison: oakridge.comparison, profile: dishes, timing: oakridge.timing, now: oakridge.now,
            billingCycleEnd: Self.at(480), currencyCode: "USD", timeZone: "UTC"))
        #expect(try #require(breakdowns.last).title == "Start now")
    }

    @Test("An explicit action word wins over the kind")
    func explicitVerbWins() throws {
        let oakridge = Self.oakridgeSunday()
        let tub = LoadProfile(id: "tub", name: "Hot tub", kind: .custom, energyKwh: 20, durationHours: 4,
                              carSettings: nil, size: .large, actionVerb: "Heat")
        let breakdowns = SmartShiftPresentation.costBreakdowns(.init(
            comparison: oakridge.comparison, profile: tub, timing: oakridge.timing, now: oakridge.now,
            billingCycleEnd: Self.at(480), currencyCode: "USD", timeZone: "UTC"))
        #expect(try #require(breakdowns.last).title == "Heat now")
    }

    @Test("A blank action word falls back to the kind")
    func blankVerbFallsBack() throws {
        let oakridge = Self.oakridgeSunday()
        var car = oakridge.car
        car.actionVerb = "  "
        let breakdowns = SmartShiftPresentation.costBreakdowns(.init(
            comparison: oakridge.comparison, profile: car, timing: oakridge.timing, now: oakridge.now,
            billingCycleEnd: Self.at(480), currencyCode: "USD", timeZone: "UTC"))
        #expect(try #require(breakdowns.last).title == "Charge now")
    }
}
