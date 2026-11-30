import CloudKit
import Foundation
@testable import PWUsage
import PWUsageCore

/// Builds the CloudKit record an older build saved for a layout record, so tests can read it back
/// through `SolarLayoutCloudRecordSerializer.parseRecord`. The app no longer writes these.
enum SolarLayoutCloudRecordFixture {
    static func recordID(for scope: SolarForecastSiteScope) -> CKRecord.ID {
        CKRecord.ID(recordName: "\(scope.accountScopeID).\(scope.siteID)",
                    zoneID: SolarLayoutCloudRecordSerializer.zoneID)
    }

    static func make(from layoutRecord: SolarLayoutRecord, scope: SolarForecastSiteScope) -> CKRecord {
        let record = CKRecord(recordType: SolarLayoutCloudRecordSerializer.recordType, recordID: recordID(for: scope))
        record["accountScopeID"] = scope.accountScopeID as CKRecordValue
        record["siteID"] = scope.siteID as CKRecordValue
        apply(layoutRecord.location?.rounded, prefix: "", to: record)
        record.encryptedValues["locationSetAt"] = layoutRecord.locationSetAt as CKRecordValue?
        record["result"] = layoutRecord.result.flatMap { (try? JSONEncoder().encode($0)) as CKRecordValue? }
        record["detectedAt"] = layoutRecord.detectedAt as CKRecordValue?
        record["attemptedAt"] = layoutRecord.attemptedAt as CKRecordValue?
        record["detectorVersion"] = layoutRecord.detectorVersion as CKRecordValue?
        apply(layoutRecord.resultLocation?.rounded, prefix: "result", to: record)
        record.encryptedValues["manualLayout"] = layoutRecord.manualLayout.flatMap {
            (try? JSONEncoder().encode($0)) as CKRecordValue?
        }
        record.encryptedValues["manualSetAt"] = layoutRecord.manualSetAt as CKRecordValue?
        return record
    }

    private static func apply(_ location: SolarHomeLocation?, prefix: String, to record: CKRecord) {
        let key = { (name: String) in prefix.isEmpty ? name : prefix + name.prefix(1).uppercased() + name.dropFirst() }
        record.encryptedValues[key("latitude")] = location?.latitude as CKRecordValue?
        record.encryptedValues[key("longitude")] = location?.longitude as CKRecordValue?
        record.encryptedValues[key("source")] = location?.source.rawValue as CKRecordValue?
    }
}
