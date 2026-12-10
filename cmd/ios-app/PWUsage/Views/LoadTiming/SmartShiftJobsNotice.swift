import Foundation
import PWUsageCore
import SwiftUI

/// What the Smart Shift screen says about the Jobs list itself, apart from the answer on the card.
enum SmartShiftJobsNotice: Equatable {
    case none
    /// The fetch failed and the saved list is showing.
    case offline
    /// The fetch failed and there is no saved list.
    case unavailable

    static var offlineMessage: String {
        String(localized: "smartShift.jobsNotice.offlineMessage",
               defaultValue: "Showing saved jobs. Changes need a connection.")
    }

    static var unavailableTitle: String {
        String(localized: "smartShift.jobsNotice.unavailableTitle", defaultValue: "Can't load your jobs")
    }

    static var unavailableDetail: String {
        String(localized: "smartShift.jobsNotice.unavailableDetail",
               defaultValue: "Check your connection and try again.")
    }

    static func from(_ state: JobsLoadState) -> SmartShiftJobsNotice {
        switch state {
        case .loading, .loaded: .none
        case .showingCached: .offline
        case .failed: .unavailable
        }
    }
}

extension View {
    /// Shows the store's last failed write, and clears it on OK. A view that presents a sheet can't present
    /// an alert too, so it passes `isSuppressed` while that sheet is up and the sheet shows the alert itself.
    func jobsErrorAlert(_ store: LoadProfileStore, isSuppressed: Bool = false) -> some View {
        alert("Couldn’t update jobs", isPresented: Binding(
            get: { store.lastError != nil && !isSuppressed },
            set: { if !$0 { store.lastError = nil } }
        )) {
            Button("OK", role: .cancel) { store.lastError = nil }
        } message: {
            Text(store.lastError ?? "")
        }
    }
}

/// The saved-copy note under the Job selector.
struct SmartShiftJobsOfflineNote: View {
    @ObservedObject var store: LoadProfileStore

    var body: some View {
        if SmartShiftJobsNotice.from(store.loadState) == .offline {
            Text(SmartShiftJobsNotice.offlineMessage)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
