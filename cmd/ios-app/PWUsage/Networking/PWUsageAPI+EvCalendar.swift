import Foundation
import PWUsageCore

@MainActor
protocol EvCalendarAPI: AnyObject {
    func fetchEvCalendarForecast(siteID: String, syncIfStale: Bool) async throws -> EvCalendarForecast
    func syncEvCalendar(siteID: String, force: Bool) async throws -> EvCalendarForecast
    func fetchEvCalendarTrips(siteID: String) async throws -> EvCalendarTripsResponse
    func fetchEvTransientMapStops(siteID: String, date: String?) async throws -> EvTransientMapStopsResponse
    func setEvTripExcluded(siteID: String, tripID: Int, excluded: Bool) async throws -> EvTripMutationResponse
    func setEvTripChained(siteID: String, tripID: Int, chained: Bool) async throws -> EvTripMutationResponse
    func ignoreEvTripLocation(siteID: String, tripID: Int, label: String?) async throws -> EvTripMutationResponse
    func addEvIgnoredLocation(siteID: String, location: String, label: String?) async throws -> EvTripMutationResponse
    func removeEvIgnoredLocation(siteID: String, ignoredID: Int) async throws -> EvTripMutationResponse
    func fetchEvCalendarSubscriptions(siteID: String) async throws -> EvCalendarSubscriptionsResponse
    func createEvCalendarSubscription(
        siteID: String,
        url: String,
        label: String,
        taggedOnly: Bool,
        maxRoundTripMiles: Double
    ) async throws -> EvSubscriptionMutationResponse
    func updateEvCalendarSubscription(
        siteID: String,
        subscriptionID: String,
        label: String,
        taggedOnly: Bool,
        maxRoundTripMiles: Double
    ) async throws -> EvSubscriptionMutationResponse
    func deleteEvCalendarSubscription(siteID: String, subscriptionID: String) async throws -> [EvCalendarSubscription]
    func confirmDetectedEvCharge(
        siteID: String,
        vehicleJobID: String,
        socPct: Double,
        chargeEndedAt: String
    ) async throws -> EvCalendarForecast
    func dismissDetectedEvCharge(siteID: String, chargeEndedAt: String) async throws -> EvCalendarForecast
}

extension PWUsageAPI {
    func fetchEvCalendarForecast(siteID: String, syncIfStale: Bool) async throws -> EvCalendarForecast {
        let query = syncIfStale ? [] : [URLQueryItem(name: "sync", value: "0")]
        let url = try makeSiteURL(siteID: siteID, suffix: "ev-calendar/forecast", queryItems: query)
        let envelope: EvCalendarForecastEnvelope = try await decodeJSON(URLRequest(url: url))
        return envelope.forecast
    }

    func syncEvCalendar(siteID: String, force: Bool) async throws -> EvCalendarForecast {
        let url = try makeSiteURL(siteID: siteID, suffix: "ev-calendar/sync")
        let req = try jsonRequest(url: url, method: "POST", body: SyncBody(force: force))
        let envelope: EvCalendarForecastEnvelope = try await decodeJSON(req)
        return envelope.forecast
    }

    func fetchEvCalendarTrips(siteID: String) async throws -> EvCalendarTripsResponse {
        let url = try makeSiteURL(siteID: siteID, suffix: "ev-calendar/trips")
        return try await decodeJSON(URLRequest(url: url))
    }

    func fetchEvTransientMapStops(siteID: String, date: String?) async throws -> EvTransientMapStopsResponse {
        let query = date.map { [URLQueryItem(name: "date", value: $0)] } ?? []
        let url = try makeSiteURL(siteID: siteID, suffix: "ev-calendar/map-stops", queryItems: query)
        return try await decodeJSON(URLRequest(url: url))
    }

    func setEvTripExcluded(siteID: String, tripID: Int, excluded: Bool) async throws -> EvTripMutationResponse {
        let url = try makeSiteURL(siteID: siteID, suffix: "ev-calendar/trips/\(tripID)")
        let req = try jsonRequest(url: url, method: "PATCH", body: TripExcludedBody(excluded: excluded))
        return try await decodeJSON(req)
    }

    func setEvTripChained(siteID: String, tripID: Int, chained: Bool) async throws -> EvTripMutationResponse {
        let url = try makeSiteURL(siteID: siteID, suffix: "ev-calendar/trips/\(tripID)")
        let req = try jsonRequest(url: url, method: "PATCH", body: TripChainBody(chainOverride: chained))
        return try await decodeJSON(req)
    }

    func ignoreEvTripLocation(siteID: String, tripID: Int, label: String?) async throws -> EvTripMutationResponse {
        let url = try makeSiteURL(siteID: siteID, suffix: "ev-calendar/ignored-locations")
        let req = try jsonRequest(url: url, method: "POST", body: IgnoreTripBody(tripId: tripID, label: label))
        return try await decodeJSON(req)
    }

    func addEvIgnoredLocation(
        siteID: String,
        location: String,
        label: String?
    ) async throws -> EvTripMutationResponse {
        let url = try makeSiteURL(siteID: siteID, suffix: "ev-calendar/ignored-locations")
        let req = try jsonRequest(url: url, method: "POST", body: IgnorePlaceBody(location: location, label: label))
        return try await decodeJSON(req)
    }

    func removeEvIgnoredLocation(siteID: String, ignoredID: Int) async throws -> EvTripMutationResponse {
        var req = URLRequest(url: try makeSiteURL(siteID: siteID, suffix: "ev-calendar/ignored-locations/\(ignoredID)"))
        req.httpMethod = "DELETE"
        return try await decodeJSON(req)
    }

    func fetchEvCalendarSubscriptions(siteID: String) async throws -> EvCalendarSubscriptionsResponse {
        let url = try makeSiteURL(siteID: siteID, suffix: "ev-calendar/subscriptions")
        return try await decodeJSON(URLRequest(url: url))
    }

    func createEvCalendarSubscription(
        siteID: String,
        url icsURL: String,
        label: String,
        taggedOnly: Bool,
        maxRoundTripMiles: Double
    ) async throws -> EvSubscriptionMutationResponse {
        let endpoint = try makeSiteURL(siteID: siteID, suffix: "ev-calendar/subscriptions")
        let body = CreateSubscriptionBody(
            url: icsURL,
            label: label,
            taggedOnly: taggedOnly,
            maxRoundTripMiles: maxRoundTripMiles
        )
        return try await decodeJSON(try jsonRequest(url: endpoint, method: "POST", body: body))
    }

    func updateEvCalendarSubscription(
        siteID: String,
        subscriptionID: String,
        label: String,
        taggedOnly: Bool,
        maxRoundTripMiles: Double
    ) async throws -> EvSubscriptionMutationResponse {
        let encodedID = try pathSegment(subscriptionID)
        let endpoint = try makeSiteURL(siteID: siteID, suffix: "ev-calendar/subscriptions/\(encodedID)")
        let body = UpdateSubscriptionBody(
            label: label,
            taggedOnly: taggedOnly,
            maxRoundTripMiles: maxRoundTripMiles
        )
        return try await decodeJSON(try jsonRequest(url: endpoint, method: "PATCH", body: body))
    }

    func deleteEvCalendarSubscription(
        siteID: String,
        subscriptionID: String
    ) async throws -> [EvCalendarSubscription] {
        let encodedID = try pathSegment(subscriptionID)
        var req = URLRequest(url: try makeSiteURL(siteID: siteID, suffix: "ev-calendar/subscriptions/\(encodedID)"))
        req.httpMethod = "DELETE"
        let response: EvSubscriptionsListEnvelope = try await decodeJSON(req)
        return response.subscriptions
    }

    func confirmDetectedEvCharge(
        siteID: String,
        vehicleJobID: String,
        socPct: Double,
        chargeEndedAt: String
    ) async throws -> EvCalendarForecast {
        let url = try makeSiteURL(siteID: siteID, suffix: "ev-calendar/soc")
        let body = ConfirmChargeBody(
            action: "confirm_charge",
            vehicleJobId: vehicleJobID,
            socPct: socPct,
            chargeEndedAt: chargeEndedAt
        )
        let req = try jsonRequest(url: url, method: "POST", body: body)
        let envelope: EvCalendarForecastEnvelope = try await decodeJSON(req)
        return envelope.forecast
    }

    func dismissDetectedEvCharge(siteID: String, chargeEndedAt: String) async throws -> EvCalendarForecast {
        let url = try makeSiteURL(siteID: siteID, suffix: "ev-calendar/soc")
        let body = DismissChargeBody(action: "dismiss_charge", chargeEndedAt: chargeEndedAt)
        let req = try jsonRequest(url: url, method: "POST", body: body)
        let envelope: EvCalendarForecastEnvelope = try await decodeJSON(req)
        return envelope.forecast
    }

    private func jsonRequest<Body: Encodable>(url: URL, method: String, body: Body) throws -> URLRequest {
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONEncoder().encode(body)
        return req
    }

    private func decodeJSON<Response: Decodable>(_ req: URLRequest) async throws -> Response {
        let data = try await perform(req)
        do {
            return try JSONDecoder().decode(Response.self, from: data)
        } catch {
            throw PWUsageAPIError.invalidResponse
        }
    }

    private func pathSegment(_ value: String) throws -> String {
        let allowed = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/%?#"))
        guard !value.isEmpty, let encoded = value.addingPercentEncoding(withAllowedCharacters: allowed) else {
            throw PWUsageAPIError.invalidResponse
        }
        return encoded
    }
}

private struct SyncBody: Encodable { let force: Bool }
private struct TripExcludedBody: Encodable { let excluded: Bool }
private struct TripChainBody: Encodable { let chainOverride: Bool }
private struct IgnoreTripBody: Encodable { let tripId: Int; let label: String? }
private struct IgnorePlaceBody: Encodable { let location: String; let label: String? }

private struct CreateSubscriptionBody: Encodable {
    let url: String
    let label: String
    let taggedOnly: Bool
    let maxRoundTripMiles: Double
}

private struct UpdateSubscriptionBody: Encodable {
    let label: String
    let taggedOnly: Bool
    let maxRoundTripMiles: Double
}

private struct ConfirmChargeBody: Encodable {
    let action: String
    let vehicleJobId: String
    let socPct: Double
    let chargeEndedAt: String
}

private struct DismissChargeBody: Encodable {
    let action: String
    let chargeEndedAt: String
}
