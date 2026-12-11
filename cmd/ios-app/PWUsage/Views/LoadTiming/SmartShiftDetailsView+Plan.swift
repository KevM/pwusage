import Foundation
import PWUsageCore
import SwiftUI

/// The numbers behind a server charging plan, as rows ready to show: one group per charge. Days and times
/// are in the site's time zone. The page itself keeps to plain words.
struct EvPlanDetails: Equatable {
    struct Row: Equatable {
        let label: String
        let value: String
    }

    struct Charge: Equatable, Identifiable {
        let id: Int
        let title: String
        let rows: [Row]
    }

    static let beforeTripLabel = "Charging right before your trip"

    let charges: [Charge]

    init(plan: EvVehicleChargePlan, timeZoneID: String, currencyCode: String, locale: Locale = .current) {
        let sessions = [plan.charge1, plan.charge2].compactMap(\.self)
        charges = sessions.enumerated().map { index, session in
            let title = sessions.count == 1 ? "Charge" : (index == 0 ? "First charge" : "Next charge")
            return Charge(id: index, title: title, rows: Self.rows(
                for: session, timeZoneID: timeZoneID, currencyCode: currencyCode, locale: locale))
        }
    }

    private static func rows(for session: EvPlannedChargeSession, timeZoneID: String, currencyCode: String,
                             locale: Locale) -> [Row] {
        var rows = [
            Row(label: "When", value: window(session, timeZoneID: timeZoneID, locale: locale)),
            Row(label: "Battery", value: "\(percent(session.fromSocPct, locale: locale)) → "
                + "\(percent(session.toSocPct, locale: locale))"),
            Row(label: "Energy", value: kwh(session.wallKwh, locale: locale)),
            Row(label: "Rate period", value: session.periodName)
        ]
        if shownKwh(session.exportCushionKwh) > 0 {
            rows.append(Row(label: "Export cushion", value: kwh(session.exportCushionKwh, locale: locale)))
        }
        if shownKwh(session.gridKwh) > 0 {
            rows.append(Row(label: "From the grid", value: kwh(session.gridKwh, locale: locale)))
        }
        let cost = { DashboardPresentation.currency($0, code: currencyCode, locale: locale) }
        rows.append(Row(label: "Cost", value: cost(session.estimatedCost)))
        rows.append(Row(label: beforeTripLabel, value: cost(session.baselineCost)))
        return rows
    }

    /// "Thu, Dec 17, 7:00 PM – 11:00 PM", or both days when the charge runs past midnight.
    private static func window(_ session: EvPlannedChargeSession, timeZoneID: String, locale: Locale) -> String {
        guard let start = EvCalendarDateFormatting.parseISO(session.startAt),
              let end = EvCalendarDateFormatting.parseISO(session.endAt) else {
            return "\(session.startAt) – \(session.endAt)"
        }
        let timeZone = TimeZone(identifier: timeZoneID) ?? .gmt
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        func day(_ date: Date) -> String {
            var style = Date.FormatStyle(locale: locale).weekday(.abbreviated).month(.abbreviated).day()
            style.timeZone = timeZone
            return style.format(date)
        }
        func time(_ date: Date) -> String {
            var style = Date.FormatStyle(date: .omitted, time: .shortened, locale: locale)
            style.timeZone = timeZone
            return style.format(date)
        }
        let startText = "\(day(start)), \(time(start))"
        let endText = calendar.isDate(start, inSameDayAs: end) ? time(end) : "\(day(end)), \(time(end))"
        return "\(startText) – \(endText)"
    }

    private static func percent(_ value: Double, locale: Locale) -> String {
        "\(value.formatted(.number.precision(.fractionLength(0)).locale(locale)))%"
    }

    private static func kwh(_ value: Double, locale: Locale) -> String {
        "\(value.formatted(.number.precision(.fractionLength(1)).locale(locale))) kWh"
    }

    /// What `kwh` would show, so an amount that reads "0.0 kWh" is left out.
    private static func shownKwh(_ value: Double) -> Double { (value * 10).rounded() / 10 }
}

extension SmartShiftDetailsView {
    /// One section per charge. A plan has no bank chart: the chart describes the on-device estimate, which
    /// can suggest a different time.
    @ViewBuilder
    func planSections(_ details: EvPlanDetails) -> some View {
        if details.charges.isEmpty {
            Section { Text("No charge is planned right now.").foregroundStyle(.secondary) }
        }
        ForEach(details.charges) { charge in
            Section(charge.title) {
                ForEach(charge.rows, id: \.label) { row in
                    LabeledContent(row.label, value: row.value)
                        .monospacedDigit()
                        .accessibilityElement(children: .combine)
                }
            }
        }
    }
}
