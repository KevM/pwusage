import Foundation

struct MobileSessionExchange: Codable, Equatable {
    let attemptId: String
    let code: String
    let verifier: String
    let state: String
}

/// The `site_auth` cookie a session exchange returned, not yet stored. The exchange
/// opts out of URLSession's cookie handling, so the cookie reaches the shared jar only
/// when `MobileAuthService` stores it for the sign-in that still owns it.
struct MobileSessionCredential: Sendable, Equatable {
    let cookies: [HTTPCookie]
}

protocol MobileAuthAPI: Sendable {
    func exchangeSession(_ exchange: MobileSessionExchange) async throws -> MobileSessionCredential
    /// Synchronous and on the main actor, so the sign-in ownership check that precedes
    /// it cannot be overtaken before the cookie lands.
    @MainActor func store(_ credential: MobileSessionCredential)
    func logout() async throws
    @MainActor func clearSiteAuthCookie()
}
