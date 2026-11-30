import Foundation

/// Which provider a site uses. All requests evaluate the automatic provider.
public struct SolarForecastSelectionPolicy: Sendable {
    public var automaticProviderID: SolarForecastProviderID? = .openMeteo

    public init(automaticProviderID: SolarForecastProviderID? = .openMeteo) {
        self.automaticProviderID = automaticProviderID
    }
}

/// The protocol for forecast service operations.
public protocol SolarForecastServing: Actor {
    nonisolated var automaticDescriptor: SolarForecastProviderDescriptor? { get }
    nonisolated func descriptor(for id: SolarForecastProviderID) -> SolarForecastProviderDescriptor?
    func publication(
        for request: SolarForecastRequest, actuals: [MobileSolarActualsHour]?
    ) async -> SolarForecastPublication?
    func publicationAttempt(
        for request: SolarForecastRequest, actuals: [MobileSolarActualsHour]?
    ) async -> SolarForecastPublicationAttempt
    func activateAccountScope(_ accountScopeID: String?) async
    func clearAccountData() async throws
}

extension SolarForecastServing {
    public func publication(
        for request: SolarForecastRequest,
        actuals: [MobileSolarActualsHour]? = nil
    ) async -> SolarForecastPublication? {
        await publicationAttempt(for: request, actuals: actuals).publication
    }
}

/// The single place forecasts are selected, refreshed, recorded and published.
public actor SolarForecastService: SolarForecastServing {
    private let providers: [any SolarForecastProviding]
    private let policy: SolarForecastSelectionPolicy
    nonisolated public let history: SolarForecastHistory
    private let clock: any SolarForecastClock
    private var generation = 0
    private var accountScopeID: String?

    public init(
        providers: [any SolarForecastProviding],
        policy: SolarForecastSelectionPolicy = SolarForecastSelectionPolicy(),
        history: SolarForecastHistory = .shared,
        clock: any SolarForecastClock = SystemSolarForecastClock()
    ) {
        self.providers = providers
        self.policy = policy
        self.history = history
        self.clock = clock
    }

    nonisolated public func descriptor(for id: SolarForecastProviderID) -> SolarForecastProviderDescriptor? {
        providers.first { $0.descriptor.id == id }?.descriptor
    }

    public func selectedProviderID(for request: SolarForecastRequest) async -> SolarForecastProviderID? {
        await select(request)?.provider.descriptor.id
    }

    nonisolated public var automaticDescriptor: SolarForecastProviderDescriptor? {
        policy.automaticProviderID.flatMap { descriptor(for: $0) }
    }

    /// Refreshes the selected provider and publishes its batch if it is fresh enough and
    /// covers the request, corrected once when measured `actuals` are given. `nil` means use
    /// history. History always receives the raw batch.
    public func publication(
        for request: SolarForecastRequest,
        actuals: [MobileSolarActualsHour]? = nil
    ) async -> SolarForecastPublication? {
        await publicationAttempt(for: request, actuals: actuals).publication
    }

    public func publicationAttempt(
        for request: SolarForecastRequest,
        actuals: [MobileSolarActualsHour]? = nil
    ) async -> SolarForecastPublicationAttempt {
        let started = generation
        guard let (provider, configuration) = await select(request), configuration.readiness == .ready else {
            return .init(outcome: .setupRequired, diagnostic: "Automatic forecast is not configured")
        }
        let result = await provider.refresh(request)
        guard started == generation, !Task.isCancelled else { return .init(outcome: .cancelled) }
        let candidate: SolarForecastRawBatch? = if let batch = result.batch { batch } else {
            await provider.cachedForecast(for: request)
        }
        guard started == generation, !Task.isCancelled else { return .init(outcome: .cancelled) }
        guard let batch = candidate,
              batch.cacheRevision == configuration.cacheRevision,
              batch.fingerprint == configuration.fingerprint,
              batch.isUsable(for: request, descriptor: provider.descriptor, now: clock.now()) else {
            return .init(providerID: provider.descriptor.id, outcome: result.outcome, diagnostic: result.diagnostic
                ?? "No fresh forecast covering the requested period is available")
        }
        let identity = SolarForecastHistoryIdentity(
            accountScopeID: request.scope.accountScopeID, siteID: request.scope.siteID,
            providerID: batch.providerID, fingerprint: batch.fingerprint
        )
        await history.record(identity: identity, intervals: batch.intervals, fetchedAt: batch.fetchedAt)
        var intervals = batch.intervals
        var summary = SolarForecastCorrectionSummary.identity
        if let actuals {
            (intervals, summary) = await corrected(
                batch, identity: identity, siteTimeZone: request.siteTimeZone, actuals: actuals
            )
        }
        guard started == generation, !Task.isCancelled else { return .init(outcome: .cancelled) }
        let publication = SolarForecastPublication(
            descriptor: provider.descriptor, intervals: intervals, fetchedAt: batch.fetchedAt,
            coverage: batch.coverage, fingerprint: batch.fingerprint, configurationRevision: batch.cacheRevision,
            outcome: result.outcome, diagnostic: result.diagnostic, correction: summary
        )
        return .init(publication: publication, providerID: provider.descriptor.id,
                     outcome: result.outcome, diagnostic: result.diagnostic)
    }

    /// Raw intervals scaled by factors trained on this identity's own raw history, separately
    /// per lead-time cohort. Never trains on corrected output.
    func corrected(
        _ batch: SolarForecastRawBatch,
        identity: SolarForecastHistoryIdentity,
        siteTimeZone: TimeZone,
        actuals: [MobileSolarActualsHour]
    ) async -> ([SolarForecastInterval], SolarForecastCorrectionSummary) {
        let now = clock.now()
        let from = SiteTimeZone(siteTimeZone).startOfDay(
            addingDays: -SolarForecastCorrection.trainingDays, to: now
        )
        var factors: [SolarForecastTrainingCohort: SolarForecastCorrection] = [:]
        for cohort in SolarForecastTrainingCohort.allCases {
            let past = await history.pastForecast(
                identity: identity, cohort: cohort, from: from, to: now, siteTimeZone: siteTimeZone
            )
            factors[cohort] = SolarForecastCorrection.derive(
                pastForecastWh: past, actuals: actuals, siteTimeZone: siteTimeZone, now: now
            )
        }
        let cohorts = SolarForecastCohortCorrection(
            sameDay: factors[.sameDay] ?? .identity, dayAhead: factors[.dayAhead] ?? .identity
        )
        let summary = SolarForecastCorrectionSummary(
            sameDayFactors: cohorts.sameDay.hourFactors, dayAheadFactors: cohorts.dayAhead.hourFactors,
            sameDaySamples: cohorts.sameDay.samples, dayAheadSamples: cohorts.dayAhead.samples
        )
        let applied = cohorts.apply(
            to: batch.intervals, fetchedAt: batch.fetchedAt, siteTimeZone: siteTimeZone, acClipKw: batch.acClipKw
        )
        return (applied, summary)
    }

    public func activateAccountScope(_ accountScopeID: String?) async {
        if accountScopeID != self.accountScopeID { generation += 1 }
        self.accountScopeID = accountScopeID
        for provider in providers { await provider.activateAccountScope(accountScopeID) }
    }

    /// Fences in-flight work, then clears every provider's account data and history.
    /// Every step runs; the first error is rethrown.
    public func clearAccountData() async throws {
        generation += 1
        var firstError: (any Error)?
        for provider in providers {
            do { try await provider.clearAccountData() } catch { firstError = firstError ?? error }
        }
        do { try await history.clearAccountData() } catch { firstError = firstError ?? error }
        if let firstError { throw firstError }
    }

    private func select(
        _ request: SolarForecastRequest
    ) async -> (provider: any SolarForecastProviding, configuration: SolarForecastConfiguration)? {
        guard let automatic = providers.first(where: { $0.descriptor.id == policy.automaticProviderID }) else {
            return nil
        }
        let configuration = await automatic.configuration(for: request)
        return configuration.readiness == .ready ? (automatic, configuration) : nil
    }
}
