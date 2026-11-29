#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

extension SiteJobsSnapshot {
    /// The local guess for an optimistic request, mirroring `SmartShiftJobsRepo`. Create and duplicate
    /// return `self` unchanged, as does any request whose Job isn't here.
    public func applying(_ request: SiteJobRequest) -> SiteJobsSnapshot {
        if let id = request.jobID, !profiles.contains(where: { $0.id == id }) { return self }
        switch request {
        case .create, .duplicate:
            return self
        case let .update(id, edit):
            return replacing(id) { $0.applying(edit) }
        case let .quickEditCharge(id, current, target):
            return replacing(id) { $0.applyingQuickEdit(current: current, target: target) }
        case let .delete(id):
            return deleting(id)
        case let .reorder(orderedIDs):
            return reordering(orderedIDs)
        case let .select(id):
            var next = self
            next.selectedProfileID = id
            if profiles.first(where: { $0.id == id })?.kind == .car { next.lastEVProfileID = id }
            return next
        }
    }

    private func replacing(_ id: String, _ change: (LoadProfile) -> LoadProfile) -> SiteJobsSnapshot {
        var next = self
        next.profiles = profiles.map { $0.id == id ? change($0) : $0 }
        return next
    }

    private func deleting(_ id: String) -> SiteJobsSnapshot {
        var next = self
        next.profiles = profiles.filter { $0.id != id }
        if selectedProfileID == id { next.selectedProfileID = next.profiles.first?.id }
        if lastEVProfileID == id {
            let cars = next.profiles.filter { $0.kind == .car }
            let selectedCar = cars.first { $0.id == next.selectedProfileID }
            next.lastEVProfileID = (selectedCar ?? cars.first)?.id
        }
        return next
    }

    private func reordering(_ orderedIDs: [String]) -> SiteJobsSnapshot {
        guard orderedIDs.count == profiles.count, Set(orderedIDs) == Set(profiles.map(\.id)) else { return self }
        var next = self
        let byID = Dictionary(uniqueKeysWithValues: profiles.map { ($0.id, $0) })
        next.profiles = orderedIDs.compactMap { byID[$0] }
        return next
    }
}

extension LoadProfile {
    func applying(_ edit: ProfileEdit) -> LoadProfile {
        var updated = self
        if let name = edit.name { updated.name = JobGlyphs.trimmedWhitespace(name) }
        updated.energyKwh = edit.energyKwh
        updated.durationHours = edit.durationHours
        if edit.updatesSize { updated.size = edit.size } else if let size = edit.size { updated.size = size }
        if let actionVerb = edit.actionVerb { updated.actionVerb = Self.trimmedOrNil(actionVerb) }
        if let symbol = edit.symbol { updated.symbol = Self.trimmedOrNil(symbol) }
        if kind == .car { updated.carSettings = edit.carSettings ?? carSettings }
        return updated
    }

    func applyingQuickEdit(current: Double?, target: Double?) -> LoadProfile {
        guard kind == .car, var settings = carSettings else { return self }
        if let current { settings = CarChargeSteps.settings(settings, settingCurrent: current) }
        if let target { settings = CarChargeSteps.settings(settings, settingTarget: target) }
        var updated = self
        updated.carSettings = settings
        if let estimate = LoadTimingEstimator.carChargeEstimate(settings: settings), estimate.batteryKwh > 0 {
            updated.energyKwh = estimate.batteryKwh
            updated.durationHours = estimate.durationHours
        }
        return updated
    }

    private static func trimmedOrNil(_ value: String) -> String? {
        let trimmed = JobGlyphs.trimmedWhitespace(value)
        return trimmed.isEmpty ? nil : trimmed
    }
}
