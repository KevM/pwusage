import SwiftUI

/// Each Home card's phase, and the invisible placeholders that keep a waiting
/// card the size of the loaded one.
extension DashboardView {
    private static func status<Response>(_ state: DashboardEndpointState<Response>) -> HomeEndpointStatus {
        HomeEndpointStatus(hasResponse: state.response != nil, wait: state.freshReadingWait)
    }

    func livePhase(at now: Date) -> HomeCardPhase {
        HomeLoadingPresentation.phase(Self.status(coordinator.power), now: now)
    }

    func summaryPhase(at now: Date) -> HomeCardPhase {
        HomeLoadingPresentation.phase(Self.status(coordinator.today), now: now)
    }

    func smartShiftPhase(at now: Date) -> HomeCardPhase {
        guard coordinator.canFetchTariffs, coordinator.activeTariffTimeline == nil else {
            return summaryPhase(at: now)
        }
        return HomeLoadingPresentation.combinedPhase(
            Self.status(coordinator.today),
            Self.status(coordinator.tariffs),
            now: now
        )
    }

    func billPhase(at now: Date) -> HomeCardPhase {
        HomeLoadingPresentation.phase(Self.status(coordinator.bill), now: now)
    }

    var cardTransition: AnyTransition {
        reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.98))
    }

    var cardAnimation: Animation { reduceMotion ? .easeInOut(duration: 0.2) : .smooth }

    // MARK: Placeholders

    var livePlaceholder: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(alignment: .center, spacing: 12) {
                Text(verbatim: "100%")
                    .font(.system(.largeTitle, design: .rounded, weight: .bold))
                Image(systemName: "battery.100percent")
                    .font(.system(size: 44, weight: .bold))
            }
            Divider()
            LivePowerFlowCards(flow: HomeLoadingPresentation.placeholderFlow(held: liveReadings(now: .now)?.flow))
        }
    }

    var todayPlaceholder: some View {
        // Nonzero nets, so the grid and battery tiles keep their direction line.
        adaptiveGrid(TodayEnergyPresentation.tiles(homeKwh: 21.6, solarKwh: 15.2, gridNetKwh: 9.8,
                                                   batteryNetKwh: -3.4))
    }

    var billPlaceholder: some View {
        billCardContent(cost: "$000.00", cycle: "Jan 1 – Jan 31")
    }

    var smartShiftPlaceholder: some View {
        smartShiftCardContent(DashboardPresentation.LoadTimingSummary(
            title: "Placeholder", rate: "$0.00", balance: "0 kWh", message: nil, accessibilityLabel: ""))
    }

    // MARK: Card content shared by the loaded cards and their placeholders

    func billCardContent(cost: String, cycle: String) -> some View {
        HStack(spacing: 16) {
            Image(systemName: AppTab.bill.systemImage)
                .symbolVariant(.fill)
                .font(.title2.weight(.semibold))
                .foregroundStyle(Color.emphasis)
                .frame(width: 48, height: 48)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(cost)
                    .font(.title2.weight(.bold))
                    .foregroundStyle(.primary)
                    .monospacedDigit()
                Text(cycle)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 4)
            Image(systemName: "chevron.right")
                .flipsForRightToLeftLayoutDirection(true)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.tertiary)
                .accessibilityHidden(true)
        }
        .contentShape(Rectangle())
    }

    func smartShiftCardContent(_ summary: DashboardPresentation.LoadTimingSummary) -> some View {
        HStack(spacing: 14) {
            Image(systemName: AppTab.smartShift.systemImage)
                .symbolVariant(.fill)
                .font(.title2.weight(.semibold))
                .foregroundStyle(Color.emphasis)
                .frame(width: 48, height: 48)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(summary.title)
                    .font(.headline)
                    .foregroundStyle(.primary)
                if let rate = summary.rate {
                    Text(rate)
                        .font(.subheadline.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(.primary)
                }
                if let balance = summary.balance {
                    Text(balance)
                        .font(.footnote)
                        .foregroundStyle(summary.isBanked ? .green : .secondary)
                }
                if let message = summary.message {
                    Text(message)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: "chevron.right")
                .flipsForRightToLeftLayoutDirection(true)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.tertiary)
                .accessibilityHidden(true)
        }
        .contentShape(Rectangle())
    }
}
