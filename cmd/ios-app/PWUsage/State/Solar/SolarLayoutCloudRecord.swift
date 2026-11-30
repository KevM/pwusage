import CloudKit
import Foundation
import PWUsageCore

/// Reads the solar layout records an older build saved to iCloud. Nothing writes them any more.
enum SolarLayoutCloudRecordSerializer {
    static let zoneID = CKRecordZone.ID(zoneName: "SolarLayout", ownerName: CKCurrentUserDefaultName)
    static let recordType = "SolarLayoutRecord"

    static func parseRecord(
        _ record: CKRecord
    ) -> (scope: SolarForecastSiteScope, record: SolarLayoutRecord)? {
        guard let scope = parseScope(record) else { return nil }
        let location = parseLocation(in: record)
        let locationSetAt = record.encryptedValues["locationSetAt"] as? Date

        let result = (record["result"] as? Data).flatMap {
            try? JSONDecoder().decode(DetectedSolarLayout.self, from: $0)
        }
        let detectedAt = record["detectedAt"] as? Date
        let attemptedAt = record["attemptedAt"] as? Date
        let detectorVersion = record["detectorVersion"] as? Int
        let resultLocation = parseLocation("result", in: record) ?? (result != nil ? location : nil)

        let manualLayout = (record.encryptedValues["manualLayout"] as? Data).flatMap {
            try? JSONDecoder().decode(ManualSolarLayout.self, from: $0)
        }
        let manualSetAt = record.encryptedValues["manualSetAt"] as? Date

        let layoutRecord = SolarLayoutRecord(
            location: location,
            locationSetAt: locationSetAt,
            result: result,
            detectedAt: detectedAt,
            attemptedAt: attemptedAt,
            detectorVersion: detectorVersion,
            resultLocation: resultLocation,
            manualLayout: manualLayout,
            manualSetAt: manualSetAt
        )
        return (scope, layoutRecord)
    }

    private static func parseScope(_ record: CKRecord) -> SolarForecastSiteScope? {
        if let account = record["accountScopeID"] as? String,
           let site = record["siteID"] as? String,
           !account.isEmpty, !site.isEmpty {
            return SolarForecastSiteScope(accountScopeID: account, siteID: site)
        }
        let parts = record.recordID.recordName.split(separator: ".", maxSplits: 1)
        guard parts.count == 2, !parts[0].isEmpty, !parts[1].isEmpty else { return nil }
        return SolarForecastSiteScope(accountScopeID: String(parts[0]), siteID: String(parts[1]))
    }

    private static func parseLocation(_ prefix: String = "", in record: CKRecord) -> SolarHomeLocation? {
        let latKey = prefix.isEmpty ? "latitude" : "\(prefix)Latitude"
        let lonKey = prefix.isEmpty ? "longitude" : "\(prefix)Longitude"
        let srcKey = prefix.isEmpty ? "source" : "\(prefix)Source"
        guard let lat = record.encryptedValues[latKey] as? Double,
              let lon = record.encryptedValues[lonKey] as? Double else { return nil }
        let srcStr = record.encryptedValues[srcKey] as? String
        let source = srcStr.flatMap(SolarLocationSource.init(rawValue:)) ?? .device
        let loc = SolarHomeLocation(latitude: lat, longitude: lon, source: source)
        return loc.isValid ? loc.rounded : nil
    }
}
