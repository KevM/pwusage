import CryptoKit
import Foundation

// Maps the server's solar layout row and manual layout to the app's records and back. Pure: the
// calendar is passed in (call sites use `Calendar.current`, as the editor does).

extension SolarLayoutRecord {
    public init(server row: ServerSolarLayoutRow, siteID: String, calendar: Calendar) {
        self.init(
            location: Self.location(row.latitude, row.longitude, row.locationSource),
            locationSetAt: row.locationSetAt,
            result: row.result,
            detectedAt: row.detectedAt,
            attemptedAt: row.attemptedAt,
            detectorVersion: row.detectorVersion,
            resultLocation: Self.location(row.resultLatitude, row.resultLongitude, row.resultLocationSource),
            manualLayout: row.manualLayout.map { ManualSolarLayout(server: $0, siteID: siteID, calendar: calendar) },
            manualSetAt: row.manualSetAt
        )
    }

    private static func location(
        _ latitude: Double?, _ longitude: Double?, _ source: SolarLocationSource?
    ) -> SolarHomeLocation? {
        guard let latitude, let longitude, let source else { return nil }
        return SolarHomeLocation(latitude: latitude, longitude: longitude, source: source)
    }
}

extension ManualSolarLayout {
    public init(server: ServerManualLayout, siteID: String, calendar: Calendar) {
        let systems = server.systems.enumerated().map { systemIndex, system in
            let prefix = "\(siteID)|s\(systemIndex)"
            return ManualSolarSystem(
                id: ServerLayoutIDs.id(system.id, seed: prefix, content: ServerLayoutIDs.content(of: system)),
                label: system.label,
                installDate: Self.installDate(month: system.installMonth, year: system.installYear, calendar: calendar),
                inverterAcKw: system.inverterAcKw,
                faces: system.faces.enumerated().map { faceIndex, face in
                    ManualSolarFace(
                        id: ServerLayoutIDs.id(
                            face.id, seed: "\(prefix)|f\(faceIndex)", content: ServerLayoutIDs.content(of: face)
                        ),
                        label: face.label,
                        panelCount: face.panelCount,
                        panelWatts: face.panelWatts,
                        azimuthDegrees: face.azimuthDegrees,
                        tiltDegrees: face.tiltDegrees
                    )
                }
            )
        }
        self.init(systems: systems)
    }

    private static func installDate(month: Int?, year: Int?, calendar: Calendar) -> Date? {
        guard let month, let year else { return nil }
        return calendar.date(from: DateComponents(year: year, month: month, day: 1))
    }

    /// Whether another system fits the server's limit.
    public var canAddSystem: Bool { systems.count < ServerManualLimits.maxSystems }

    /// Nil when the layout fits the server's limits; otherwise a short reason to show the owner.
    public var serverLimitIssue: String? {
        if systems.isEmpty { return "Add at least one system." }
        if systems.count > ServerManualLimits.maxSystems {
            return "Add at most \(ServerManualLimits.maxSystems) systems."
        }
        return systems.lazy.compactMap(\.serverLimitIssue).first
    }
}

extension ManualSolarSystem {
    /// Whether another roof face fits the server's limit.
    public var canAddFace: Bool { faces.count < ServerManualLimits.maxFaces }

    var serverLimitIssue: String? {
        if let issue = ServerManualLimits.labelIssue(label) { return issue }
        if let date = installDate {
            let year = Calendar.current.component(.year, from: date)
            if !ServerManualLimits.years.contains(year) { return "Use an install year from 1990 to 2100." }
        }
        if let inverter = inverterAcKw, !(inverter > 0 && inverter <= ServerManualLimits.maxInverterKw) {
            return "Use an inverter size above 0 and up to 500 kW."
        }
        if faces.isEmpty { return "Add at least one roof face to each system." }
        if faces.count > ServerManualLimits.maxFaces {
            return "Add at most \(ServerManualLimits.maxFaces) roof faces to a system."
        }
        return faces.lazy.compactMap(\.serverLimitIssue).first
    }
}

extension ManualSolarFace {
    var serverLimitIssue: String? {
        if let issue = ServerManualLimits.labelIssue(label) { return issue }
        if !(1 ... ServerManualLimits.maxPanels).contains(panelCount) {
            return "Use 1 to 10,000 panels on a face."
        }
        if !(panelWatts > 0 && panelWatts <= ServerManualLimits.maxPanelWatts) {
            return "Use panel watts above 0 and up to 5,000."
        }
        if let azimuthDegrees, !(0 ... 360).contains(azimuthDegrees) {
            return "Use an azimuth from 0 to 360 degrees."
        }
        if let tiltDegrees, !(0 ... 90).contains(tiltDegrees) {
            return "Use a tilt from 0 to 90 degrees."
        }
        return nil
    }
}

extension ServerManualLayout {
    /// Outgoing ids are lowercased UUID strings, as the server stores them.
    public init(_ manual: ManualSolarLayout, calendar: Calendar) {
        self.init(systems: manual.systems.map { system in
            let components = system.installDate.map { calendar.dateComponents([.year, .month], from: $0) }
            return ServerManualSystem(
                id: system.id.uuidString.lowercased(),
                label: system.label,
                installMonth: components?.month,
                installYear: components?.year,
                inverterAcKw: system.inverterAcKw,
                faces: system.faces.map { face in
                    ServerManualFace(
                        id: face.id.uuidString.lowercased(),
                        label: face.label,
                        panelCount: face.panelCount,
                        panelWatts: face.panelWatts,
                        azimuthDegrees: face.azimuthDegrees,
                        tiltDegrees: face.tiltDegrees
                    )
                }
            )
        })
    }
}

/// The server's manual-layout bounds (`validateManualSolarLayout` in `solar-layout-repo.ts`).
private enum ServerManualLimits {
    static let maxSystems = 10
    static let maxFaces = 20
    static let maxLabelLength = 80
    static let years = 1990 ... 2100
    static let maxInverterKw = 500.0
    static let maxPanels = 10_000
    static let maxPanelWatts = 5_000.0

    static func labelIssue(_ label: String?) -> String? {
        // The server counts UTF-16 units after trimming.
        let trimmed = label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.utf16.count > maxLabelLength ? "Keep labels to 80 characters or fewer." : nil
    }
}

/// Stable ids for server rows that have none, so decoding the same row twice gives the same UUID.
private enum ServerLayoutIDs {
    static func id(_ serverID: String?, seed: String, content: Data) -> UUID {
        if let serverID, let parsed = UUID(uuidString: serverID) { return parsed }
        var bytes = Array(SHA256.hash(data: Data(seed.utf8) + content).prefix(16))
        bytes[6] = (bytes[6] & 0x0F) | 0x50
        bytes[8] = (bytes[8] & 0x3F) | 0x80
        return UUID(uuid: (
            bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
            bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
        ))
    }

    static func content(of face: ServerManualFace) -> Data {
        encode(ServerManualFace(
            id: nil, label: face.label, panelCount: face.panelCount, panelWatts: face.panelWatts,
            azimuthDegrees: face.azimuthDegrees, tiltDegrees: face.tiltDegrees
        ))
    }

    static func content(of system: ServerManualSystem) -> Data {
        encode(ServerManualSystem(
            id: nil, label: system.label, installMonth: system.installMonth, installYear: system.installYear,
            inverterAcKw: system.inverterAcKw,
            faces: system.faces.map {
                ServerManualFace(
                    id: nil, label: $0.label, panelCount: $0.panelCount, panelWatts: $0.panelWatts,
                    azimuthDegrees: $0.azimuthDegrees, tiltDegrees: $0.tiltDegrees
                )
            }
        ))
    }

    private static func encode(_ value: some Encodable) -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return (try? encoder.encode(value)) ?? Data()
    }
}
