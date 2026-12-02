import Foundation

/// Per-site cached primitives shared between the iOS app and widgets via the App Group `SiteStore`.
public struct SiteStoreSnapshot: Codable, Equatable, Sendable {
    public var sites: [MobileSite]
    public var selectedSiteID: String?
    public var entries: [String: Entry]
    public var serverBillSiteIDs: Set<String>?

    public init(
        sites: [MobileSite] = [],
        selectedSiteID: String? = nil,
        entries: [String: Entry] = [:],
        serverBillSiteIDs: Set<String>? = nil
    ) {
        self.sites = sites
        self.selectedSiteID = selectedSiteID
        self.entries = entries
        self.serverBillSiteIDs = serverBillSiteIDs
    }

    public struct Entry: Codable, Equatable, Sendable {
        public var metadata: Metadata?
        public var today: TodayRecord?
        public var power: Reading<MobileLivePowerResponse>?
        public var bill: Reading<MobileBillResponse>?
        public var tariffs: TariffsRecord?

        public init(
            metadata: Metadata? = nil,
            today: TodayRecord? = nil,
            power: Reading<MobileLivePowerResponse>? = nil,
            bill: Reading<MobileBillResponse>? = nil,
            tariffs: TariffsRecord? = nil
        ) {
            self.metadata = metadata
            self.today = today
            self.power = power
            self.bill = bill
            self.tariffs = tariffs
        }
    }

    public struct Metadata: Codable, Equatable, Sendable {
        public var id: String
        public var name: String
        public var timezone: String
        public var billingDay: Int
        public var currency: String

        public init(
            id: String,
            name: String,
            timezone: String = "UTC",
            billingDay: Int = 1,
            currency: String = "USD"
        ) {
            self.id = id
            self.name = name
            self.timezone = timezone
            self.billingDay = billingDay
            self.currency = currency
        }
    }

    public struct TodayRecord: Codable, Equatable, Sendable {
        public var timeZoneIdentifier: String
        public var localDate: String
        public var status: MobileLiveResponse.HistoryRefreshStatus
        public var day: SiteDayRecord?
        public var etag: String?
        public var savedAt: Date
        public var checkedAt: Date

        public init(
            timeZoneIdentifier: String,
            localDate: String,
            status: MobileLiveResponse.HistoryRefreshStatus,
            day: SiteDayRecord?,
            etag: String?,
            savedAt: Date,
            checkedAt: Date? = nil
        ) {
            self.timeZoneIdentifier = timeZoneIdentifier
            self.localDate = localDate
            self.status = status
            self.day = day
            self.etag = etag
            self.savedAt = savedAt
            self.checkedAt = checkedAt ?? savedAt
        }
    }

    public struct Reading<Response: Codable & Equatable & Sendable>: Codable, Equatable, Sendable {
        public var response: Response
        public var savedAt: Date

        public init(response: Response, savedAt: Date) {
            self.response = response
            self.savedAt = savedAt
        }
    }

    public struct TariffsRecord: Codable, Equatable, Sendable {
        public var timeline: SiteTariffsTimelineResponse
        public var etag: String?
        public var savedAt: Date

        public init(timeline: SiteTariffsTimelineResponse, etag: String?, savedAt: Date) {
            self.timeline = timeline
            self.etag = etag
            self.savedAt = savedAt
        }
    }
}
