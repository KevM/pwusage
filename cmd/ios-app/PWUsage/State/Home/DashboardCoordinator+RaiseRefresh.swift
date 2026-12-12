import Foundation

extension DashboardCoordinator {
    /// Starts the refresh a raise, sign-in or site switch needs, kept in `raiseRefreshTask` until it finishes.
    func startRaiseRefresh(_ refresh: @escaping @MainActor () async -> Void) {
        let task = Task { await refresh() }
        raiseRefreshTask = task
        Task {
            await task.value
            if raiseRefreshTask == task { raiseRefreshTask = nil }
        }
    }

    /// A Today that is in flight, or that the raise refresh is about to send, may import history.
    /// A bill priced before it lands is stale, and the refresh then prices it again, so a screen
    /// asking for the bill waits. The refresh usually fetches the bill itself, and the screen then
    /// finds it fresh.
    func waitForPendingToday() async {
        if let raiseRefreshTask { await raiseRefreshTask.value }
        if let todayTask { await todayTask.value }
    }
}
