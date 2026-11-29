import PWUsageCore
import SwiftUI

/// What the Smart Shift screen says about the Jobs list itself, apart from the answer on the card.
enum SmartShiftJobsNotice: Equatable {
    case none
    /// The fetch failed and the saved list is showing.
    case offline
    /// The fetch failed and there is no saved list.
    case unavailable

    static let offlineMessage = "Showing saved Jobs. Changes need a connection."
    static let unavailableTitle = "Can't load your Jobs"
    static let unavailableDetail = "Check your connection and try again."

    static func from(_ state: JobsLoadState) -> SmartShiftJobsNotice {
        switch state {
        case .loading, .loaded: .none
        case .showingCached: .offline
        case .failed: .unavailable
        }
    }
}

extension View {
    /// Shows the store's last failed write, and clears it on OK.
    func jobsErrorAlert(_ store: LoadProfileStore) -> some View {
        alert("Couldn’t update jobs", isPresented: Binding(
            get: { store.lastError != nil },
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
