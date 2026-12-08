import Foundation

extension String {
    /// iOS 17+ date and time formats separate a time from AM/PM with a narrow no-break space
    /// (U+202F); display labels use a plain space instead.
    func normalizingNarrowNoBreakSpaces() -> String {
        replacingOccurrences(of: "\u{202F}", with: " ")
    }
}
