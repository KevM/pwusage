import PWUsageCore
import SwiftUI
import UserNotifications

struct EvCalendarForecastSection: View {
    @Environment(\.locale) private var locale
    @ObservedObject var coordinator: DashboardCoordinator
    let siteID: String
    let selectedProfile: LoadProfile?
    let onOpenCarEditor: () -> Void
    let onOpenCarSettings: () -> Void
    let onOpenCalendarSettings: () -> Void
    var onChargeConfirmed: (() async -> Void)?

    @State private var showTrips = false
    @State private var isSyncing = false

    private var forecast: EvCalendarForecast? { coordinator.evCalendarForecast }

    private var activeVehiclePlan: EvVehicleChargePlan? {
        guard let forecast else { return nil }
        if let selectedProfile, selectedProfile.kind == .car,
           let matched = forecast.vehicles.first(where: { $0.vehicleJobId == selectedProfile.id }) {
            return matched
        }
        return forecast.vehicles.first
    }

    var body: some View {
        if let forecast {
            if forecast.hasCalendars || forecast.detectedCharge != nil {
                LoadTimingCard {
                    VStack(alignment: .leading, spacing: 14) {
                        headerRow(forecast)
                        if let issue = firstCalendarIssue(in: forecast) {
                            calendarIssueBanner(issue)
                        }
                        if let detected = forecast.detectedCharge {
                            detectedChargeBanner(detected)
                        }
                        if let plan = activeVehiclePlan {
                            vehiclePlanContent(plan, forecast: forecast)
                        }
                        if forecast.hasCalendars {
                            upcomingTripsDisclosure(forecast)
                        }
                    }
                }
            } else if selectedProfile?.kind == .car {
                setupInvitationCard
            }
        }
    }

    private func firstCalendarIssue(in forecast: EvCalendarForecast) -> EvCalendarSyncStatusPresentation.Summary? {
        for sub in forecast.subscriptions {
            let summary = EvCalendarSyncStatusPresentation.summary(for: sub.lastStatus)
            if summary.isProblem { return summary }
        }
        return nil
    }

    private func calendarIssueBanner(_ issue: EvCalendarSyncStatusPresentation.Summary) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: issue.systemImage)
                .foregroundStyle(issue.color)
                .padding(.top, 2)
            VStack(alignment: .leading, spacing: 4) {
                Text(issue.label)
                    .font(.subheadline.weight(.semibold))
                if let detail = issue.detail {
                    Text(detail)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 4)
            Button("Settings", action: onOpenCalendarSettings)
                .font(.caption.weight(.semibold))
                .buttonStyle(.bordered)
        }
        .padding(12)
        .background(issue.color.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
    }

    private var setupInvitationCard: some View {
        LoadTimingCard {
            HStack(spacing: 12) {
                Image(systemName: "calendar.badge.plus")
                    .font(.title3)
                    .foregroundStyle(.tint)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Plan charging around your calendar")
                        .font(.subheadline.weight(.semibold))
                    Text("Link an iCloud or Google calendar to plan your next two EV charges automatically.")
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

    private func headerRow(_ forecast: EvCalendarForecast) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 10) {
                Label("EV Charging Plan", systemImage: "calendar.badge.clock")
                    .font(.headline)
                Spacer(minLength: 8)
                if forecast.hasCalendars {
                    Button {
                        Task {
                            isSyncing = true
                            await coordinator.refreshEvCalendarForecast(forceSync: true)
                            isSyncing = false
                        }
                    } label: {
                        if isSyncing {
                            ProgressView()
                                .controlSize(.small)
                        } else {
                            Image(systemName: "arrow.clockwise")
                        }
                    }
                    .accessibilityLabel("Sync EV calendars")
                    .disabled(isSyncing)
                }
                Button(action: onOpenCalendarSettings) {
                    Image(systemName: "slider.horizontal.3")
                }
                .accessibilityLabel("EV Calendar settings")
            }
            Text("Multi-day schedule from your calendar drives. Plug in at the suggested start time, "
                + "or set your car's scheduled charge.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func detectedChargeBanner(_ detected: EvDetectedChargePrompt) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(
                "We noticed about \(detected.addedWallKwh.formatted(.number.precision(.fractionLength(0 ... 1)))) "
                    + "kWh of EV charging"
            )
            .font(.subheadline.weight(.semibold))
            Text("Confirm which car charged to update your forecast.")
                .font(.caption)
                .foregroundStyle(.secondary)
            HStack(spacing: 8) {
                ForEach(detected.candidates) { candidate in
                    Button {
                        Task {
                            let confirmed = await coordinator.confirmDetectedEvCharge(
                                vehicleJobID: candidate.vehicleJobId,
                                socPct: candidate.estimatedSocPct,
                                chargeEndedAt: detected.chargeEndedAt
                            )
                            if confirmed {
                                await onChargeConfirmed?()
                            }
                        }
                    } label: {
                        Text("\(candidate.vehicleName) (~\(Int(candidate.estimatedSocPct.rounded()))%)")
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
        .padding(12)
        .background(Color.accentColor.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
    }

    @ViewBuilder
    private func vehiclePlanContent(_ plan: EvVehicleChargePlan, forecast: EvCalendarForecast) -> some View {
        HStack(spacing: 8) {
            Button(action: onOpenCarEditor) {
                HStack(spacing: 6) {
                    Text(plan.vehicleName)
                        .font(.subheadline.weight(.semibold))
                    Text(
                        "\(plan.estimatedSoc.confidence == "anchored" ? "" : "est. ")"
                            + "\(Int(plan.estimatedSoc.socPct.rounded()))% → "
                            + "\(Int(plan.targetStateOfCharge.rounded()))%"
                    )
                    .font(.subheadline)
                    .monospacedDigit()
                }
            }
            .buttonStyle(.plain)
            .foregroundStyle(.tint)
            Spacer(minLength: 8)
            Text(plan.estimatedSoc.confidence == "anchored" ? "Anchored" : "Estimated")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(Color.secondary.opacity(0.14), in: Capsule())
        }

        if let charge1 = plan.charge1 {
            chargeSessionCard(title: "Next charge", session: charge1, forecast: forecast)
            if let charge2 = plan.charge2 {
                chargeSessionCard(title: "Following charge", session: charge2, forecast: forecast)
            } else if let note = plan.avoidedChargeNote {
                Text(note)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        } else {
            emptyPlanView(plan)
        }

        if forecast.hasCalendars, coordinator.evNotificationStatus == .notDetermined {
            Button {
                Task { await coordinator.enableEvChargeNotifications() }
            } label: {
                Label("Remind me before cheap charging windows", systemImage: "bell.badge")
                    .font(.subheadline)
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
        }
    }

    @ViewBuilder
    private func emptyPlanView(_ plan: EvVehicleChargePlan) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(statusMessage(for: plan))
                .font(.subheadline)
                .foregroundStyle(.secondary)
            if plan.status == "missing_efficiency" {
                Button("Set Driving Efficiency", action: onOpenCarSettings)
                    .font(.caption.weight(.semibold))
                    .buttonStyle(.bordered)
            } else if plan.status == "no_driving" {
                Text("Events need a street address or place name in their Location field to count as drives.")
                    .font(.caption)
                    .foregroundStyle(.tertiary)
            }
        }
    }

    private func chargeSessionCard(
        title: String,
        session: EvPlannedChargeSession,
        forecast: EvCalendarForecast
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .center) {
                Text(title)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                Spacer()
                Text(session.periodName)
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.tint)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 2)
                    .background(Color.accentColor.opacity(0.12), in: Capsule())
            }
            HStack(alignment: .firstTextBaseline) {
                let startTime = EvCalendarDateFormatting.sessionTime(
                    session.startAt, timeZoneID: forecast.timeZone, locale: locale
                )
                Text("Plug in \(startTime)")
                    .font(.subheadline.weight(.semibold))
                Spacer(minLength: 8)
                Text("+\(session.wallKwh.formatted(.number.precision(.fractionLength(0 ... 1)))) kWh")
                    .font(.subheadline.weight(.semibold))
                    .monospacedDigit()
            }
            chargeSessionMetaRow(session, forecast: forecast)
            if let coveredDay = EvCalendarDateFormatting.coveredThrough(session.coveredThroughDate, locale: locale) {
                Text("Covers planned driving through \(coveredDay)")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            if session.usesExportCushion, session.exportCushionKwh > 0 {
                let cushion = session.exportCushionKwh.formatted(.number.precision(.fractionLength(0 ... 1)))
                Text("Uses \(cushion) kWh from your export cushion")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(12)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
    }

    private func chargeSessionMetaRow(
        _ session: EvPlannedChargeSession,
        forecast: EvCalendarForecast
    ) -> some View {
        HStack(spacing: 8) {
            Text("\(Int(session.fromSocPct.rounded()))% → \(Int(session.toSocPct.rounded()))%")
                .font(.caption)
                .foregroundStyle(.secondary)
                .monospacedDigit()
            Text("·")
                .font(.caption)
                .foregroundStyle(.tertiary)
            Text("Est. \(DashboardPresentation.currency(session.estimatedCost, code: forecast.currencyCode))")
                .font(.caption)
                .foregroundStyle(.secondary)
                .monospacedDigit()
            if session.estimatedSavings >= 0.25 {
                let saved = DashboardPresentation.currency(session.estimatedSavings, code: forecast.currencyCode)
                Spacer(minLength: 4)
                Text("Saves \(saved)")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.green)
            }
        }
    }

    private func upcomingTripsDisclosure(_ forecast: EvCalendarForecast) -> some View {
        DisclosureGroup("Upcoming trips & map", isExpanded: $showTrips) {
            EvTripsMapSection(
                api: coordinator.evCalendarAPI,
                siteID: siteID,
                focusedVehicleJobID: activeVehiclePlan?.vehicleJobId,
                refreshToken: forecast.generatedAt
            ) { updated in
                Task { await coordinator.applyEvCalendarForecast(updated) }
            }
            .padding(.top, 8)
        }
        .font(.subheadline.weight(.medium))
    }

    private func statusMessage(for plan: EvVehicleChargePlan) -> String {
        switch plan.status {
        case "covered":
            "Enough charge for your next 10 days of planned driving."
        case "no_driving":
            "No calendar trips or daily baseline miles planned over the next 10 days."
        case "missing_efficiency":
            "Set this car's driving efficiency to estimate trip energy."
        case "insufficient_time":
            "Not enough time to charge before your next trip at this charging level. Start charging now if you can."
        case "exceeds_capacity":
            "Planned driving exceeds a full battery charge above your comfort floor. "
                + "Plan a public fast charge along the way."
        default:
            "Calendar trips synced. Add a rate plan to schedule cheap charging windows."
        }
    }
}

private enum EvCalendarDateFormatting {
    static func sessionTime(_ iso: String, timeZoneID: String, locale: Locale) -> String {
        let withFrac = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        let plain = Date.ISO8601FormatStyle(includingFractionalSeconds: false)
        guard let date = (try? withFrac.parse(iso)) ?? (try? plain.parse(iso)) else { return iso }
        var style = Date.FormatStyle(date: .abbreviated, time: .shortened, locale: locale)
        style.timeZone = TimeZone(identifier: timeZoneID) ?? .gmt
        return style.format(date)
    }

    static func coveredThrough(_ isoDate: String, locale: Locale) -> String? {
        let parts = isoDate.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        var comps = DateComponents()
        comps.year = parts[0]
        comps.month = parts[1]
        comps.day = parts[2]
        comps.hour = 12
        guard let date = calendar.date(from: comps) else { return nil }
        var style = Date.FormatStyle(locale: locale).weekday(.abbreviated).month(.abbreviated).day()
        style.timeZone = .gmt
        return style.format(date)
    }
}
