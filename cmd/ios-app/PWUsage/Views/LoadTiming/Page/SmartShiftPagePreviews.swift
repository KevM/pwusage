#if DEBUG
    import PWUsageCore
    import SwiftUI

    /// Sample content for the page's previews. Assembly belongs to the screen; this only shows the pieces.
    private enum SamplePage {
        static let car = LoadProfile(
            id: "ioniq", name: "Ioniq 5", kind: .car, energyKwh: 30, durationHours: 6,
            carSettings: CarLoadSettings(
                capacityKwh: 77, initialStateOfCharge: 70, targetStateOfCharge: 80, chargingLevel: .level2))

        static let zone = "America/Los_Angeles"

        static func trips(unlocated: Int = 0) -> EvTripSummary {
            let names = ["Dentist", "Groceries", "Soccer practice", "Gym", "Dinner downtown", "Office", "Piano lesson"]
            let start = Date().addingTimeInterval(20 * 3600)
            let trips = names.enumerated().map { index, name in
                let begin = start.addingTimeInterval(Double(index) * 9 * 3600)
                return EvSavedTrip(EvTripForecast(
                    id: index, subscriptionId: "s", vehicleJobId: "ioniq", eventUidHash: "h\(index)",
                    date: "2026-12-11", startAt: Date.ISO8601FormatStyle().format(begin),
                    endAt: Date.ISO8601FormatStyle().format(begin.addingTimeInterval(3600)), displayTitle: name,
                    distanceMiles: nil, estimatedWallKwh: nil, chainedFromPrevious: false, excluded: false,
                    skipReason: index < unlocated ? "location_not_found" : nil))
            }
            return EvTripSummary(trips: trips, jobID: "ioniq", now: Date())
        }

        static let detectedCharge = EvDetectedChargePrompt(
            vehicleJobId: "ioniq", vehicleName: "Ioniq 5", addedWallKwh: 20, estimatedSocPct: 78,
            chargeEndedAt: "2026-12-17T18:00:00Z",
            candidates: [
                EvDetectedChargeCandidate(vehicleJobId: "ioniq", vehicleName: "Ioniq 5", estimatedSocPct: 78)
            ])

        static let carAnswer = SmartShiftAnswer(
            headline: "Plug in Wed at 7:00 PM", savings: "Save about $7.56",
            detail: "Covers your trips through Sat, Dec 19", nextCharge: "Next charge: Sat at 9:00 PM")

        static let choices = [
            SmartShiftChoice(id: .recommended, label: "Tomorrow 8:00 AM", price: "$0.42", caption: "Mostly Off-Peak"),
            SmartShiftChoice(id: .now, label: "Now", price: "$1.20", caption: "Peak")
        ]

        static let level = SmartShiftBatteryLevel(profile: car, plan: nil)
    }

    private struct CarPage: View {
        var notice: SmartShiftNotice?
        var body: some View {
            SmartShiftPage {
                if let notice { SmartShiftNoticeView(notice: notice) }
                SmartShiftAnswerCard(answer: SamplePage.carAnswer, onRemind: {})
                if let level = SamplePage.level { SmartShiftBatteryCard(level: level, onEdit: {}) }
            } supporting: {
                SmartShiftTripsSection(
                    summary: SamplePage.trips(unlocated: 1), timeZoneID: SamplePage.zone, onSeeAll: {})
            } footer: {
                SmartShiftDetailsRow(action: {})
            }
        }
    }

    private struct StartTimesPage: View {
        var answer: SmartShiftAnswer
        var hasBattery = false
        var body: some View {
            SmartShiftPage {
                SmartShiftAnswerCard(answer: answer)
                if hasBattery, let level = SamplePage.level { SmartShiftBatteryCard(level: level, onEdit: {}) }
            } supporting: {
                SmartShiftStartTimesSection(choices: SamplePage.choices, suggested: .recommended)
            } footer: {
                SmartShiftDetailsRow(action: {})
            }
        }
    }

    private func background<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        content().background { SectionTheme.loadTiming.screenBackground }
    }

    #Preview("Car with trips") { background { CarPage() } }

    #Preview("Car with a notice") {
        background {
            CarPage(notice: .detectedCharge(SamplePage.detectedCharge))
        }
    }

    #Preview("Car without a calendar") {
        background {
            StartTimesPage(
                answer: SmartShiftAnswer(
                    headline: "Plug in tomorrow at 8:00 AM", savings: "Save about $0.78"),
                hasBattery: true)
        }
    }

    #Preview("Dishwasher") {
        background {
            StartTimesPage(answer: SmartShiftAnswer(headline: "Start now", detail: "No cheaper time today"))
        }
    }

    #Preview("Blocked") {
        background {
            StartTimesPage(answer: .blocked("Rates for the next few hours aren't available yet."))
        }
    }

    #Preview("Loading") { background { SmartShiftPageLoading() } }

    #Preview("Largest text") {
        background { CarPage() }.environment(\.dynamicTypeSize, .accessibility5)
    }

    #Preview("Landscape, larger text", traits: .fixedLayout(width: 844, height: 390)) {
        background { CarPage() }.environment(\.dynamicTypeSize, .xxxLarge)
    }

    #Preview("700 pt wide", traits: .fixedLayout(width: 700, height: 560)) { background { CarPage() } }
#endif
