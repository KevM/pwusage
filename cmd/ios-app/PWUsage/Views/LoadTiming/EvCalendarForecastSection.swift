import PWUsageCore
import SwiftUI
import UserNotifications

struct EvCalendarForecastSection<Header: View, Footer: View>: View {
    @Environment(\.locale) private var locale
    @ObservedObject var coordinator: DashboardCoordinator
    let siteID: String
    let selectedProfile: LoadProfile?
    let isPrimaryHeroCard: Bool
    let onOpenCarSettings: () -> Void
    let onOpenCalendarSettings: () -> Void
    let onOpenTrips: () -> Void
    var onChargeConfirmed: (() async -> Void)?
    @ViewBuilder let header: () -> Header
    @ViewBuilder let footer: () -> Footer

    @State private var isSyncing = false

    private var forecast: EvCalendarForecast? { coordinator.evCalendarForecast }

    private var activeVehiclePlan: EvVehicleChargePlan? {
        guard let forecast else { return nil }
        if let selectedProfile, selectedProfile.kind == .car,
           let matched = forecast.vehicles.first(where: { $0.vehicleJobId == selectedProfile.id }) {
            return matched
        }
        return selectedProfile?.kind == .car ? forecast.vehicles.first : nil
    }

    var body: some View {
        if let forecast {
            if isPrimaryHeroCard, let plan = activeVehiclePlan {
                unifiedHeroCard(plan, forecast: forecast)
            } else if forecast.detectedCharge != nil || (selectedProfile?.kind == .car && forecast.hasCalendars) {
                compactSecondaryCard(forecast)
            } else if selectedProfile?.kind == .car {
                setupInvitationCard
            }
        }
    }

    private func unifiedHeroCard(_ plan: EvVehicleChargePlan, forecast: EvCalendarForecast) -> some View {
        LoadTimingCard {
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 8) {
                    header()
                    calendarToolbarButtons(hasCalendars: forecast.hasCalendars)
                }
                if let issue = firstCalendarIssue(in: forecast) {
                    calendarIssueBanner(issue)
                }
                if let detected = forecast.detectedCharge {
                    detectedChargeBanner(detected)
                }
                heroVerdict(plan, forecast: forecast)
                notificationPromptIfNeeded(forecast)
                if forecast.hasCalendars {
                    Divider()
                    upcomingTripsDisclosure(forecast)
                }
                footer()
            }
        }
    }

    private func compactSecondaryCard(_ forecast: EvCalendarForecast) -> some View {
        LoadTimingCard {
            VStack(alignment: .leading, spacing: 12) {
                if forecast.hasCalendars, selectedProfile?.kind == .car {
                    HStack(spacing: 8) {
                        Label("EV Calendar", systemImage: "calendar")
                            .font(.subheadline.weight(.semibold))
                        Spacer(minLength: 8)
                        calendarToolbarButtons(hasCalendars: true)
                    }
                }
                if let issue = firstCalendarIssue(in: forecast) {
                    calendarIssueBanner(issue)
                }
                if let detected = forecast.detectedCharge {
                    detectedChargeBanner(detected)
                }
                if let plan = activeVehiclePlan {
                    secondaryPlanNote(plan)
                }
                if forecast.hasCalendars, selectedProfile?.kind == .car {
                    upcomingTripsDisclosure(forecast)
                }
            }
        }
    }

    private func calendarToolbarButtons(hasCalendars: Bool) -> some View {
        HStack(spacing: 12) {
            if hasCalendars {
                Button {
                    Task {
                        isSyncing = true
                        await coordinator.refreshEvCalendarForecast(forceSync: true)
                        isSyncing = false
                    }
                } label: {
                    if isSyncing {
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: "arrow.clockwise")
                            .font(.subheadline)
                    }
                }
                .accessibilityLabel("Sync EV calendars")
                .disabled(isSyncing)
            }
            Button(action: onOpenCalendarSettings) {
                Image(systemName: "calendar.badge.clock")
                    .font(.subheadline)
            }
            .accessibilityLabel("EV Calendar settings")
        }
        .foregroundStyle(.secondary)
    }

    @ViewBuilder
    private func heroVerdict(_ plan: EvVehicleChargePlan, forecast: EvCalendarForecast) -> some View {
        if let charge1 = plan.charge1 {
            VStack(alignment: .leading, spacing: 8) {
                let headline = EvCalendarDateFormatting.plugInHeadline(
                    charge1.startAt, timeZoneID: forecast.timeZone, now: Date(), locale: locale
                )
                Text(headline)
                    .font(.title2.bold())
                    .fixedSize(horizontal: false, vertical: true)

                primaryMetricsLine(charge1, forecast: forecast)
                primaryCoverageLine(charge1, forecast: forecast)

                if let charge2 = plan.charge2 {
                    followingChargeRow(charge2, forecast: forecast)
                }
            }
        } else {
            VStack(alignment: .leading, spacing: 4) {
                Text(heroStatusTitle(for: plan.status))
                    .font(.title2.bold())
                Text(heroStatusSubtitle(for: plan.status))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private func primaryMetricsLine(
        _ session: EvPlannedChargeSession,
        forecast: EvCalendarForecast
    ) -> some View {
        HStack(spacing: 6) {
            Text("\(Int(session.fromSocPct.rounded()))% → \(Int(session.toSocPct.rounded()))%")
            Text("·").foregroundStyle(.tertiary)
            Text("+\(session.wallKwh.formatted(.number.precision(.fractionLength(0 ... 1)))) kWh")
            Text("·").foregroundStyle(.tertiary)
            Text(DashboardPresentation.currency(session.estimatedCost, code: forecast.currencyCode))
            Spacer(minLength: 4)
            if session.estimatedSavings >= 0.25 {
                let saved = DashboardPresentation.currency(session.estimatedSavings, code: forecast.currencyCode)
                Text("Saves \(saved)")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.green)
            }
        }
        .font(.subheadline)
        .foregroundStyle(.secondary)
        .monospacedDigit()
        .lineLimit(1)
        .minimumScaleFactor(0.85)
    }

    private func primaryCoverageLine(
        _ session: EvPlannedChargeSession,
        forecast: EvCalendarForecast
    ) -> some View {
        HStack(spacing: 8) {
            Text(session.periodName)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.tint)
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(Color.accentColor.opacity(0.12), in: Capsule())

            if let day = EvCalendarDateFormatting.coveredThrough(session.coveredThroughDate, locale: locale) {
                Text("Covers through \(day)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if session.usesExportCushion, session.exportCushionKwh > 0 {
                let cushion = session.exportCushionKwh.formatted(.number.precision(.fractionLength(0 ... 1)))
                Text("· \(cushion) kWh cushion")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private func followingChargeRow(
        _ session: EvPlannedChargeSession,
        forecast: EvCalendarForecast
    ) -> some View {
        let time = EvCalendarDateFormatting.shortSessionTime(
            session.startAt, timeZoneID: forecast.timeZone, locale: locale
        )
        let kwh = session.wallKwh.formatted(.number.precision(.fractionLength(0 ... 1)))
        let cost = DashboardPresentation.currency(session.estimatedCost, code: forecast.currencyCode)
        return HStack(spacing: 6) {
            Text("Next")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            Text(time)
                .font(.caption.weight(.medium))
            Text("· +\(kwh) kWh · \(cost)")
                .font(.caption)
                .foregroundStyle(.secondary)
                .monospacedDigit()
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
    }

    @ViewBuilder
    private func notificationPromptIfNeeded(_ forecast: EvCalendarForecast) -> some View {
        if forecast.hasCalendars, coordinator.evNotificationStatus == .notDetermined {
            Button {
                Task { await coordinator.enableEvChargeNotifications() }
            } label: {
                Label("Remind me before charging", systemImage: "bell.badge")
                    .font(.subheadline)
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
        }
    }

    @ViewBuilder
    private func secondaryPlanNote(_ plan: EvVehicleChargePlan) -> some View {
        if plan.status == "missing_efficiency" {
            HStack(spacing: 10) {
                Text("Set driving efficiency to estimate trip energy.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer(minLength: 8)
                Button("Set Efficiency", action: onOpenCarSettings)
                    .font(.caption.weight(.semibold))
                    .buttonStyle(.bordered)
            }
        } else if plan.status == "no_driving" {
            Text("No trips with locations in the next 10 days.")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }

    private var setupInvitationCard: some View {
        LoadTimingCard {
            HStack(spacing: 12) {
                Image(systemName: "calendar.badge.plus")
                    .font(.title3)
                    .foregroundStyle(.tint)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Plan around your calendar")
                        .font(.subheadline.weight(.semibold))
                    Text("Link a calendar to schedule EV charging automatically.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                Button("Set Up", action: onOpenCalendarSettings)
                    .buttonStyle(.borderedProminent)
                    .controlSize(.small)
            }
        }
    }

    private func firstCalendarIssue(in forecast: EvCalendarForecast) -> EvCalendarSyncStatusPresentation.Summary? {
        forecast.subscriptions.map { EvCalendarSyncStatusPresentation.summary(for: $0.lastStatus) }
            .first(where: \.isProblem)
    }

    private func calendarIssueBanner(_ issue: EvCalendarSyncStatusPresentation.Summary) -> some View {
        HStack(alignment: .center, spacing: 10) {
            Image(systemName: issue.systemImage)
                .foregroundStyle(issue.color)
            Text(issue.label)
                .font(.caption.weight(.semibold))
            Spacer(minLength: 4)
            Button("Settings", action: onOpenCalendarSettings)
                .font(.caption.weight(.semibold))
                .buttonStyle(.bordered)
        }
        .padding(10)
        .background(issue.color.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
    }

    private func detectedChargeBanner(_ detected: EvDetectedChargePrompt) -> some View {
        let kwh = detected.addedWallKwh.formatted(.number.precision(.fractionLength(0 ... 1)))
        return VStack(alignment: .leading, spacing: 8) {
            Label("~\(kwh) kWh EV charge detected", systemImage: "bolt.car.fill")
                .font(.subheadline.weight(.semibold))
            HStack(spacing: 8) {
                ForEach(detected.candidates) { candidate in
                    Button {
                        Task {
                            let confirmed = await coordinator.confirmDetectedEvCharge(
                                vehicleJobID: candidate.vehicleJobId,
                                socPct: candidate.estimatedSocPct,
                                chargeEndedAt: detected.chargeEndedAt
                            )
                            if confirmed { await onChargeConfirmed?() }
                        }
                    } label: {
                        Text("\(candidate.vehicleName) → ~\(Int(candidate.estimatedSocPct.rounded()))%")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.borderedProminent)
                }
                Button("Not mine") {
                    Task { await coordinator.dismissDetectedEvCharge(chargeEndedAt: detected.chargeEndedAt) }
                }
                .font(.caption)
                .buttonStyle(.bordered)
            }
        }
        .padding(10)
        .background(Color.accentColor.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
    }

    private func upcomingTripsDisclosure(_: EvCalendarForecast) -> some View {
        let tripCount = activeVehiclePlan?.dailyTotals.reduce(0) { $0 + $1.tripCount } ?? 0
        return Button(action: onOpenTrips) {
            HStack(spacing: 8) {
                Label("Upcoming trips & map", systemImage: "map")
                    .font(.subheadline.weight(.medium))
                Spacer(minLength: 8)
                if tripCount > 0 {
                    Text("\(tripCount) \(tripCount == 1 ? "trip" : "trips")")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                }
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.tertiary)
            }
            .frame(minHeight: 40)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(.tint)
    }

    private func heroStatusTitle(for status: String) -> String {
        switch status {
        case "covered": "No charge needed"
        case "no_driving": "No trips planned"
        case "insufficient_time": "Plug in now"
        case "exceeds_capacity": "Charge to 100%"
        default: "Charging plan"
        }
    }

    private func heroStatusSubtitle(for status: String) -> String {
        switch status {
        case "covered": "Enough charge for your next 10 days of planned driving."
        case "no_driving": "No active calendar trips in the next 10 days."
        case "insufficient_time": "Tight window before your next trip at this charge level."
        case "exceeds_capacity": "Planned trips exceed a full battery — plan a fast charge along the way."
        default: "Add a rate plan to schedule cheap charging windows."
        }
    }
}
