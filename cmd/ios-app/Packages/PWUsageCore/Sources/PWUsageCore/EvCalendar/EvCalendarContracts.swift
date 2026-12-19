#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

public struct EvCalendarSubscription: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let siteId: String
    public let label: String
    /// Masked host only; the decrypted `.ics` URL is never returned.
    public let urlHost: String
    public let taggedOnly: Bool
    public let maxRoundTripMiles: Double
    public let lastFetchedAt: String?
    public let lastParsedAt: String?
    public let lastStatus: String?

    public init(
        id: String, siteId: String, label: String, urlHost: String,
        taggedOnly: Bool, maxRoundTripMiles: Double,
        lastFetchedAt: String? = nil, lastParsedAt: String? = nil, lastStatus: String? = nil
    ) {
        self.id = id
        self.siteId = siteId
        self.label = label
        self.urlHost = urlHost
        self.taggedOnly = taggedOnly
        self.maxRoundTripMiles = maxRoundTripMiles
        self.lastFetchedAt = lastFetchedAt
        self.lastParsedAt = lastParsedAt
        self.lastStatus = lastStatus
    }
}

public struct EvIgnoredLocation: Codable, Equatable, Identifiable, Sendable {
    public let id: Int
    public let label: String
    public let createdAt: String

    public init(id: Int, label: String, createdAt: String) {
        self.id = id
        self.label = label
        self.createdAt = createdAt
    }
}

public struct EvCalendarSubscriptionsResponse: Codable, Equatable, Sendable {
    public let subscriptions: [EvCalendarSubscription]
    public let ignoredLocations: [EvIgnoredLocation]

    public init(subscriptions: [EvCalendarSubscription], ignoredLocations: [EvIgnoredLocation]) {
        self.subscriptions = subscriptions
        self.ignoredLocations = ignoredLocations
    }
}

public struct EvTripForecast: Codable, Equatable, Identifiable, Sendable {
    public let id: Int
    public let subscriptionId: String
    public let vehicleJobId: String
    public let eventUidHash: String
    public let date: String
    public let startAt: String
    public let endAt: String
    public let displayTitle: String
    public let distanceMiles: Double?
    public let estimatedWallKwh: Double?
    public let chainedFromPrevious: Bool
    public let excluded: Bool
    public let skipReason: String?

    public init(
        id: Int, subscriptionId: String, vehicleJobId: String, eventUidHash: String,
        date: String, startAt: String, endAt: String, displayTitle: String,
        distanceMiles: Double?, estimatedWallKwh: Double?,
        chainedFromPrevious: Bool, excluded: Bool, skipReason: String? = nil
    ) {
        self.id = id
        self.subscriptionId = subscriptionId
        self.vehicleJobId = vehicleJobId
        self.eventUidHash = eventUidHash
        self.date = date
        self.startAt = startAt
        self.endAt = endAt
        self.displayTitle = displayTitle
        self.distanceMiles = distanceMiles
        self.estimatedWallKwh = estimatedWallKwh
        self.chainedFromPrevious = chainedFromPrevious
        self.excluded = excluded
        self.skipReason = skipReason
    }
}

public struct EvLatLng: Codable, Equatable, Sendable {
    public let latitude: Double
    public let longitude: Double

    public init(latitude: Double, longitude: Double) {
        self.latitude = latitude
        self.longitude = longitude
    }
}

public struct EvTransientMapStop: Codable, Equatable, Identifiable, Sendable {
    public let eventUidHash: String
    public let vehicleJobId: String
    public let date: String
    public let title: String
    public let latitude: Double
    public let longitude: Double

    public var id: String { EvTripForecast.stableKey(eventUidHash: eventUidHash, vehicleJobId: vehicleJobId) }

    public init(
        eventUidHash: String, vehicleJobId: String, date: String,
        title: String, latitude: Double, longitude: Double
    ) {
        self.eventUidHash = eventUidHash
        self.vehicleJobId = vehicleJobId
        self.date = date
        self.title = title
        self.latitude = latitude
        self.longitude = longitude
    }
}

public struct EvCalendarTripsResponse: Codable, Equatable, Sendable {
    public let trips: [EvTripForecast]
    public let ignoredLocations: [EvIgnoredLocation]
    public let home: EvLatLng?

    public init(trips: [EvTripForecast], ignoredLocations: [EvIgnoredLocation], home: EvLatLng?) {
        self.trips = trips
        self.ignoredLocations = ignoredLocations
        self.home = home
    }
}

public struct EvTransientMapStopsResponse: Codable, Equatable, Sendable {
    public let home: EvLatLng?
    public let stops: [EvTransientMapStop]

    public init(home: EvLatLng?, stops: [EvTransientMapStop]) {
        self.home = home
        self.stops = stops
    }
}

public struct EvVehicleCurrentSoc: Codable, Equatable, Sendable {
    public let socPct: Double
    public let source: String
    public let confidence: String
    public let recordedAt: String

    public init(socPct: Double, source: String, confidence: String, recordedAt: String) {
        self.socPct = socPct
        self.source = source
        self.confidence = confidence
        self.recordedAt = recordedAt
    }
}

public struct EvDetectedChargeCandidate: Codable, Equatable, Identifiable, Sendable {
    public let vehicleJobId: String
    public let vehicleName: String
    public let estimatedSocPct: Double

    public var id: String { vehicleJobId }

    public init(vehicleJobId: String, vehicleName: String, estimatedSocPct: Double) {
        self.vehicleJobId = vehicleJobId
        self.vehicleName = vehicleName
        self.estimatedSocPct = estimatedSocPct
    }
}

public struct EvDetectedChargePrompt: Codable, Equatable, Sendable {
    public let vehicleJobId: String
    public let vehicleName: String
    public let addedWallKwh: Double
    public let estimatedSocPct: Double
    public let chargeEndedAt: String
    public let candidates: [EvDetectedChargeCandidate]

    public init(
        vehicleJobId: String, vehicleName: String, addedWallKwh: Double,
        estimatedSocPct: Double, chargeEndedAt: String, candidates: [EvDetectedChargeCandidate]
    ) {
        self.vehicleJobId = vehicleJobId
        self.vehicleName = vehicleName
        self.addedWallKwh = addedWallKwh
        self.estimatedSocPct = estimatedSocPct
        self.chargeEndedAt = chargeEndedAt
        self.candidates = candidates
    }
}

public struct EvDailyDrivingTotal: Codable, Equatable, Sendable {
    public let date: String
    public let totalWallKwh: Double
    public let tripCount: Int

    public init(date: String, totalWallKwh: Double, tripCount: Int) {
        self.date = date
        self.totalWallKwh = totalWallKwh
        self.tripCount = tripCount
    }
}

public struct EvPlannedChargeSession: Codable, Equatable, Sendable {
    public let startAt: String
    public let endAt: String
    public let deadlineAt: String
    public let wallKwh: Double
    public let fromSocPct: Double
    public let toSocPct: Double
    public let periodName: String
    public let estimatedCost: Double
    public let baselineCost: Double
    public let estimatedSavings: Double
    public let usesExportCushion: Bool
    public let exportCushionKwh: Double
    public let gridKwh: Double
    public let coveredThroughDate: String

    public init(
        startAt: String, endAt: String, deadlineAt: String, wallKwh: Double,
        fromSocPct: Double, toSocPct: Double, periodName: String,
        estimatedCost: Double, baselineCost: Double, estimatedSavings: Double,
        usesExportCushion: Bool, exportCushionKwh: Double, gridKwh: Double,
        coveredThroughDate: String
    ) {
        self.startAt = startAt
        self.endAt = endAt
        self.deadlineAt = deadlineAt
        self.wallKwh = wallKwh
        self.fromSocPct = fromSocPct
        self.toSocPct = toSocPct
        self.periodName = periodName
        self.estimatedCost = estimatedCost
        self.baselineCost = baselineCost
        self.estimatedSavings = estimatedSavings
        self.usesExportCushion = usesExportCushion
        self.exportCushionKwh = exportCushionKwh
        self.gridKwh = gridKwh
        self.coveredThroughDate = coveredThroughDate
    }
}

public struct EvVehicleChargePlan: Codable, Equatable, Identifiable, Sendable {
    public let vehicleJobId: String
    public let vehicleName: String
    public let capacityKwh: Double
    public let targetStateOfCharge: Double
    public let comfortFloorPct: Double
    public let estimatedSoc: EvVehicleCurrentSoc
    public let status: String
    public let mode: String?
    public let avoidedChargeNote: String?
    public let total10DayWallKwh: Double
    public let coveredDays: Int
    public let dailyTotals: [EvDailyDrivingTotal]
    public let charge1: EvPlannedChargeSession?
    public let charge2: EvPlannedChargeSession?

    public var id: String { vehicleJobId }

    public init(
        vehicleJobId: String, vehicleName: String, capacityKwh: Double,
        targetStateOfCharge: Double, comfortFloorPct: Double,
        estimatedSoc: EvVehicleCurrentSoc, status: String,
        mode: String? = nil, avoidedChargeNote: String? = nil,
        total10DayWallKwh: Double, coveredDays: Int,
        dailyTotals: [EvDailyDrivingTotal],
        charge1: EvPlannedChargeSession? = nil,
        charge2: EvPlannedChargeSession? = nil
    ) {
        self.vehicleJobId = vehicleJobId
        self.vehicleName = vehicleName
        self.capacityKwh = capacityKwh
        self.targetStateOfCharge = targetStateOfCharge
        self.comfortFloorPct = comfortFloorPct
        self.estimatedSoc = estimatedSoc
        self.status = status
        self.mode = mode
        self.avoidedChargeNote = avoidedChargeNote
        self.total10DayWallKwh = total10DayWallKwh
        self.coveredDays = coveredDays
        self.dailyTotals = dailyTotals
        self.charge1 = charge1
        self.charge2 = charge2
    }
}

public struct EvCalendarBillSummary: Codable, Equatable, Sendable {
    public let hasPlannedCharges: Bool
    public let totalPlannedWallKwh: Double
    public let totalEstimatedCost: Double
    public let totalExportCushionKwh: Double
    public let totalGridKwh: Double
    public let currencyCode: String

    public init(
        hasPlannedCharges: Bool, totalPlannedWallKwh: Double,
        totalEstimatedCost: Double, totalExportCushionKwh: Double,
        totalGridKwh: Double, currencyCode: String
    ) {
        self.hasPlannedCharges = hasPlannedCharges
        self.totalPlannedWallKwh = totalPlannedWallKwh
        self.totalEstimatedCost = totalEstimatedCost
        self.totalExportCushionKwh = totalExportCushionKwh
        self.totalGridKwh = totalGridKwh
        self.currencyCode = currencyCode
    }
}

public struct EvCalendarForecast: Codable, Equatable, Sendable {
    public let siteId: String
    public let timeZone: String
    public let currencyCode: String
    public let hasCalendars: Bool
    public let subscriptions: [EvCalendarSubscription]
    public let lastSyncedAt: String?
    public let syncStatus: String?
    public let calendarSummary: String?
    public let detectedCharge: EvDetectedChargePrompt?
    public let vehicles: [EvVehicleChargePlan]
    public let billSummary: EvCalendarBillSummary
    public let generatedAt: String

    public init(
        siteId: String, timeZone: String, currencyCode: String, hasCalendars: Bool,
        subscriptions: [EvCalendarSubscription], lastSyncedAt: String? = nil,
        syncStatus: String? = nil, calendarSummary: String? = nil,
        detectedCharge: EvDetectedChargePrompt? = nil,
        vehicles: [EvVehicleChargePlan], billSummary: EvCalendarBillSummary,
        generatedAt: String
    ) {
        self.siteId = siteId
        self.timeZone = timeZone
        self.currencyCode = currencyCode
        self.hasCalendars = hasCalendars
        self.subscriptions = subscriptions
        self.lastSyncedAt = lastSyncedAt
        self.syncStatus = syncStatus
        self.calendarSummary = calendarSummary
        self.detectedCharge = detectedCharge
        self.vehicles = vehicles
        self.billSummary = billSummary
        self.generatedAt = generatedAt
    }
}

public struct EvCalendarForecastEnvelope: Codable, Equatable, Sendable {
    public let forecast: EvCalendarForecast

    public init(forecast: EvCalendarForecast) {
        self.forecast = forecast
    }
}

public struct EvTripMutationResponse: Codable, Equatable, Sendable {
    public let trips: [EvTripForecast]
    public let forecast: EvCalendarForecast?
    public let ignoredLocations: [EvIgnoredLocation]?

    public init(
        trips: [EvTripForecast],
        forecast: EvCalendarForecast? = nil,
        ignoredLocations: [EvIgnoredLocation]? = nil
    ) {
        self.trips = trips
        self.forecast = forecast
        self.ignoredLocations = ignoredLocations
    }
}

public struct EvSubscriptionMutationResponse: Codable, Equatable, Sendable {
    public let subscription: EvCalendarSubscription
    public let subscriptions: [EvCalendarSubscription]

    public init(subscription: EvCalendarSubscription, subscriptions: [EvCalendarSubscription]) {
        self.subscription = subscription
        self.subscriptions = subscriptions
    }
}

public struct EvSubscriptionsListEnvelope: Codable, Equatable, Sendable {
    public let subscriptions: [EvCalendarSubscription]

    public init(subscriptions: [EvCalendarSubscription]) {
        self.subscriptions = subscriptions
    }
}
