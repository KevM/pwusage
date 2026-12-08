import PWUsageCore
import SwiftUI
import UserNotifications

struct EvCalendarForecastSection: View {
    @ObservedObject var coordinator: DashboardCoordinator
    let siteID: String
    let selectedProfile: LoadProfile?
    let onOpenCarEditor: () -> Void
    let onOpenCalendarSettings: () -> Void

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
                    VStack(alignment: .leading, spacing: 12) {
                        headerRow(forecast)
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

    private var setupInvitationCard: some View {
        LoadTimingCard {
            HStack(spacing: 12) {
                Image(systemName: "calendar.badge.plus")
                    .foregroundStyle(.tint)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Plan charging around your calendar")
                        .font(.subheadline.weight(.semibold))
                    Text("Link a calendar to schedule the next two EV charges automatically.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                Button("Set Up", action: onOpenCalendarSettings)
                    .buttonStyle(.bordered)
            }
        }
    }

    private func headerRow(_ forecast: EvCalendarForecast) -> some View {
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
                            await coordinator.confirmDetectedEvCharge(
                                vehicleJobID: candidate.vehicleJobId,
                                socPct: candidate.estimatedSocPct,
                                chargeEndedAt: detected.chargeEndedAt
                            )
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
                Text(
                    "\(plan.vehicleName) · est. \(Int(plan.estimatedSoc.socPct.rounded()))% → "
                        + "\(Int(plan.targetStateOfCharge.rounded()))%"
                )
                .font(.subheadline.weight(.medium))
                .monospacedDigit()
            }
            .buttonStyle(.plain)
            .foregroundStyle(.tint)
            Spacer(minLength: 8)
            Text(plan.estimatedSoc.confidence == "anchored" ? "Anchored" : "Estimated")
                .font(.caption2.weight(.semibold))
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(Color.secondary.opacity(0.14), in: Capsule())
        }

        if let charge1 = plan.charge1 {
            chargeSessionCard(title: "Charge 1", session: charge1, forecast: forecast)
            if let charge2 = plan.charge2 {
                chargeSessionCard(title: "Charge 2 (lookahead)", session: charge2, forecast: forecast)
            } else if let note = plan.avoidedChargeNote {
                Text(note)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        } else {
            Text(statusMessage(for: plan))
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }

        if forecast.hasCalendars, coordinator.evNotificationStatus == .notDetermined {
            Button {
                Task { await coordinator.enableEvChargeNotifications() }
            } label: {
                Label("Remind me before cheap charging windows", systemImage: "bell.badge")
                    .font(.subheadline)
            }
            .buttonStyle(.bordered)
        }
    }

    private func chargeSessionCard(
        title: String,
        session: EvPlannedChargeSession,
        forecast: EvCalendarForecast
    ) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(title).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                Spacer()
                Text(session.periodName).font(.caption.weight(.semibold)).foregroundStyle(.tint)
            }
            Text(
                "\(formatSessionTime(session.startAt, timeZoneID: forecast.timeZone)) · "
                    + "+\(session.wallKwh.formatted(.number.precision(.fractionLength(0 ... 1)))) kWh · "
                    + "\(Int(session.fromSocPct.rounded()))% → \(Int(session.toSocPct.rounded()))%"
            )
            .font(.subheadline.weight(.medium))
            .monospacedDigit()
            HStack(spacing: 8) {
                Text("Est. \(DashboardPresentation.currency(session.estimatedCost, code: forecast.currencyCode))")
                    .font(.caption)
                    .monospacedDigit()
                if session.estimatedSavings >= 0.25 {
                    let saved = DashboardPresentation.currency(session.estimatedSavings, code: forecast.currencyCode)
                    Text("Saves \(saved) vs before driving")
                        .font(.caption)
                        .foregroundStyle(.green)
                }
            }
            if session.usesExportCushion, session.exportCushionKwh > 0 {
                let cushion = session.exportCushionKwh.formatted(.number.precision(.fractionLength(0 ... 1)))
                Text("Uses \(cushion) kWh solar export cushion")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(10)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
    }

    private func upcomingTripsDisclosure(_ forecast: EvCalendarForecast) -> some View {
        DisclosureGroup("Upcoming trips & map", isExpanded: $showTrips) {
            EvTripsMapSection(
                api: coordinator.evCalendarAPI,
                siteID: siteID,
                focusedVehicleJobID: activeVehiclePlan?.vehicleJobId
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
            "Set this car's driving efficiency in Manage Jobs to estimate trip energy."
        case "insufficient_time":
            "Not enough time to charge before your next trip at this charging level. Start charging now if you can."
        case "exceeds_capacity":
            "Planned driving exceeds a full battery charge above your comfort floor. "
                + "Plan a public fast charge along the way."
        default:
            "Calendar trips synced. Add a rate plan to schedule cheap charging windows."
        }
    }

    private func formatSessionTime(_ iso: String, timeZoneID: String) -> String {
        let withFrac = ISO8601DateFormatter()
        withFrac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        guard let date = withFrac.date(from: iso) ?? plain.date(from: iso) else { return iso }
        let fmt = DateFormatter()
        fmt.timeZone = TimeZone(identifier: timeZoneID) ?? .gmt
        fmt.dateStyle = .short
        fmt.timeStyle = .short
        return fmt.string(from: date)
    }
}
