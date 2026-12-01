import Foundation
import PWUsageCore

/// A 2024 year file (America/Chicago) with a complete day 2024-03-01 and an empty day 2024-03-02,
/// gzipped by Node exactly as the server writes it.
enum DayYearFileFixtures {
    static let gzipBase64 = """
    H4sIAAAAAAACE+3ZwWqDQBQF0H9567Gd2NrF7EI/IYVCShZTfY0DoxPGl1IR/71jEJK2ZNVFLVyQg2+UQRTuwjvQO8fOhZbMSpG4hrehZTK0b\
    ji60t4+1sl9IEU920gm1/m9osr2HZmXYTpJN0+Lmb7L9IpO1zZio3xZf9IPRut03Gitt+muTqwc0x5UhubgWTitvbnWejISj5wGlrLmaj3vU2Q6n/\
    ZZ5d/2Cd7G5zo9TKHao/cAAACWxE6RD7Y65TReBwAALDWq99EhqgEAYNlR/WpFOPZIawAA+A9pvQkl4hoAABYc1xLE+o7McG4Zi/OPbK3INYcQZR\
    7442Ioaxv3PA+V6y7mcVQ/etP8Sm+aX+9NuTlI/+vSFB8aAADQmwIAAEBvCgAA6E0BAACgNwUAAPAnvelu/ARxcfn/rzoAAA==
    """
    static let sha256 = "6484943b7d7aadbbaf0f3ca21e1c96857cc105e63ad4e7b62f75b5f4c8e321ad"
    static let byteCount = 322

    static var gzip: Data { Data(base64Encoded: gzipBase64) ?? Data() }

    static func entry(
        year: Int = 2024, version: String = "v1", sha256: String = sha256, bytes: Int = byteCount
    ) -> SiteDayYearFileEntry {
        SiteDayYearFileEntry(
            year: year, version: version, sha256: sha256, bytes: bytes, days: 2,
            url: URL(string: "https://files.test/v1/site-1/days/\(year).json.gz?X-Amz-Expires=300")
                ?? URL(fileURLWithPath: "/"))
    }

    static func manifest(_ entries: [SiteDayYearFileEntry], historyStart: String = "2023-11-28")
        -> SiteDayYearFilesManifest {
        SiteDayYearFilesManifest(
            timeZone: TimeZone(identifier: "America/Chicago") ?? .gmt, historyStart: historyStart,
            expiresAt: Date().addingTimeInterval(300), years: entries)
    }
}
