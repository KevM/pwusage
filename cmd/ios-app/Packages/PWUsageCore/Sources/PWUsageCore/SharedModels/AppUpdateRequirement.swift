import Foundation

/// Server response payload for HTTP 426 Upgrade Required.
public struct AppUpdateRequirement: Sendable, Equatable, Decodable {
    public let minVersion: String
    public let storeURL: URL?
    public let message: String?

    public init(minVersion: String, storeURL: URL? = nil, message: String? = nil) {
        self.minVersion = minVersion
        self.storeURL = storeURL
        self.message = message
    }

    private enum CodingKeys: String, CodingKey {
        case minVersion
        case storeURL = "storeUrl"
        case message = "error"
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        minVersion = try container.decodeIfPresent(String.self, forKey: .minVersion) ?? ""
        if let rawURL = try container.decodeIfPresent(String.self, forKey: .storeURL), !rawURL.isEmpty {
            storeURL = URL(string: rawURL)
        } else {
            storeURL = nil
        }
        message = try container.decodeIfPresent(String.self, forKey: .message)
    }

    /// Safe fallback when a 426 response body is missing or malformed.
    public static let fallback = AppUpdateRequirement(
        minVersion: "",
        storeURL: URL(string: "https://testflight.apple.com"),
        message: nil
    )
}
