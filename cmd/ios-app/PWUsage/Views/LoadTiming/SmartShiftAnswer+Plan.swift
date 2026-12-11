import Foundation
import PWUsageCore

extension SmartShiftAnswer {
    /// A car's answer from the server's charging plan. Days are judged in the site's time zone.
    /// `unlocatedTripCount` is how many upcoming trips the server skipped for want of a location, which changes
    /// what "no driving" means: the calendar isn't empty, its trips just weren't placed. "Nothing on your
    /// calendar" is only said when `tripsAreKnown`.
    static func plan(_ plan: EvVehicleChargePlan, plannedTripCount: Int, unlocatedTripCount: Int = 0,
                     tripsAreKnown: Bool = true, currencyCode: String, timeZoneID: String, now: Date,
                     locale: Locale = .current) -> SmartShiftAnswer {
        let trips = plannedTripCount > 0
        guard let charge = plan.charge1 else {
            return noCharge(status: plan.status, hasTrips: trips, hasUnlocatedTrips: unlocatedTripCount > 0,
                            tripsAreKnown: tripsAreKnown)
        }
        let through = EvCalendarDateFormatting.coveredThrough(charge.coveredThroughDate, locale: locale)
            ?? charge.coveredThroughDate
        let covers = trips ? "your trips" : "your usual driving"
        let isNow = EvCalendarDateFormatting.isWithin(start: charge.startAt, end: charge.endAt, now: now)
        let when = EvCalendarDateFormatting.startPhrase(
            charge.startAt, timeZoneID: timeZoneID, now: now, locale: locale)
        var answer = SmartShiftAnswer(
            headline: isNow ? "Plug in now" : "Plug in \(when.headline)",
            savings: charge.estimatedSavings >= minimumSavings
                ? saving(charge.estimatedSavings, currencyCode: currencyCode, locale: locale) : nil,
            detail: "Covers \(covers) through \(through)",
            menuLine: isNow ? "Now" : when.menu)
        if let next = plan.charge2 {
            let phrase = EvCalendarDateFormatting.startPhrase(
                next.startAt, timeZoneID: timeZoneID, now: now, locale: locale)
            answer.nextCharge = "Next charge: \(phrase.inline)"
        }
        return answer
    }

    private static func noCharge(status: String, hasTrips: Bool, hasUnlocatedTrips: Bool,
                                 tripsAreKnown: Bool) -> SmartShiftAnswer {
        switch status {
        case "covered":
            SmartShiftAnswer(headline: "No charge needed",
                             detail: hasTrips
                                 ? "Enough for your next 10 days of trips" : "Enough for your usual driving",
                             menuLine: "No charge needed")
        case "no_driving":
            SmartShiftAnswer(headline: "No trips planned",
                             detail: hasUnlocatedTrips
                                 ? "We couldn't find locations for your trips"
                                 : tripsAreKnown ? "Nothing on your calendar for the next 10 days" : nil,
                             menuLine: "No trips planned")
        case "insufficient_time":
            SmartShiftAnswer(headline: "Plug in now", detail: "Your next trip is soon", menuLine: "Now")
        case "exceeds_capacity":
            SmartShiftAnswer(headline: "Charge to 100%",
                             detail: "Your trips need more than a full battery. Plan a stop to charge.",
                             menuLine: "Charge to 100%")
        default:
            blocked("Check back in a little while.")
        }
    }
}
