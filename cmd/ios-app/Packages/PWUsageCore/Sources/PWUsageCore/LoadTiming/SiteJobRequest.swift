#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

/// One mutation of a site's Jobs, mapped to its HTTP call on `/api/site/[id]/jobs`.
/// Only the keys a case sets appear in its body; an unset optional is absent, not null,
/// except `size`, which is sent as null when an edit says it updates the size.
public enum SiteJobRequest: Equatable, Sendable {
    case create(NewProfile)
    case duplicate(id: String)
    case update(id: String, edit: ProfileEdit)
    case quickEditCharge(id: String, current: Double?, target: Double?)
    case delete(id: String)
    case reorder(orderedIDs: [String])
    case select(id: String)

    public var method: String {
        switch self {
        case .create, .duplicate: "POST"
        case .update, .quickEditCharge, .reorder, .select: "PATCH"
        case .delete: "DELETE"
        }
    }

    public var pathSuffix: String {
        switch self {
        case .create, .duplicate, .reorder, .select:
            "jobs"
        case let .update(id, _), let .quickEditCharge(id, _, _), let .delete(id):
            "jobs/\(Self.percentEncodedPathComponent(id))"
        }
    }

    /// The Job this request touches. Nil for create, duplicate and reorder.
    public var jobID: String? {
        switch self {
        case .create, .duplicate, .reorder: nil
        case let .update(id, _), let .quickEditCharge(id, _, _), let .delete(id), let .select(id): id
        }
    }

    /// Whether the app may show the change before the server confirms it.
    public var isOptimistic: Bool {
        switch self {
        case .create, .duplicate: false
        case .update, .quickEditCharge, .delete, .reorder, .select: true
        }
    }

    public func body() throws -> Data? {
        let encoder = JSONEncoder()
        switch self {
        case let .create(profile):
            return try encoder.encode(CreateBody(profile: profile))
        case let .duplicate(id):
            return try encoder.encode(["duplicateFromId": id])
        case let .update(_, edit):
            return try encoder.encode(UpdateBody(edit: edit))
        case let .quickEditCharge(_, current, target):
            return try encoder.encode(QuickEditBody(current: current, target: target))
        case .delete:
            return nil
        case let .reorder(orderedIDs):
            return try encoder.encode(["orderedIds": orderedIDs])
        case let .select(id):
            return try encoder.encode(["selectedId": id])
        }
    }

    /// Same encoding as `PWUsageAPI.makeSiteURL` uses for the site id.
    private static func percentEncodedPathComponent(_ id: String) -> String {
        let allowed = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/%?#"))
        return id.addingPercentEncoding(withAllowedCharacters: allowed) ?? id
    }
}

private enum JobBodyKey: String, CodingKey {
    case name, kind, energyKwh, durationHours, carSettings, size, actionVerb, symbol
    case quickEditCarCharge, current, target
}

private struct CreateBody: Encodable {
    let profile: NewProfile

    func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: JobBodyKey.self)
        try container.encode(profile.name, forKey: .name)
        try container.encode(profile.kind, forKey: .kind)
        try container.encode(profile.energyKwh, forKey: .energyKwh)
        try container.encode(profile.durationHours, forKey: .durationHours)
        try container.encode(profile.carSettings, forKey: .carSettings)
        try container.encode(profile.size, forKey: .size)
        try container.encode(profile.actionVerb, forKey: .actionVerb)
        try container.encode(profile.symbol, forKey: .symbol)
    }
}

private struct UpdateBody: Encodable {
    let edit: ProfileEdit

    func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: JobBodyKey.self)
        try container.encodeIfPresent(edit.name, forKey: .name)
        try container.encode(edit.energyKwh, forKey: .energyKwh)
        try container.encode(edit.durationHours, forKey: .durationHours)
        try container.encodeIfPresent(edit.carSettings, forKey: .carSettings)
        if edit.updatesSize {
            try container.encode(edit.size, forKey: .size)
        }
        try container.encodeIfPresent(edit.actionVerb, forKey: .actionVerb)
        try container.encodeIfPresent(edit.symbol, forKey: .symbol)
    }
}

private struct QuickEditBody: Encodable {
    let current: Double?
    let target: Double?

    func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: JobBodyKey.self)
        var charge = container.nestedContainer(keyedBy: JobBodyKey.self, forKey: .quickEditCarCharge)
        try charge.encodeIfPresent(current, forKey: .current)
        try charge.encodeIfPresent(target, forKey: .target)
    }
}
