import Foundation
@testable import PWUsage

/// Stands in for the clock: a wait ends only when the test says so, or when the model cancels it.
@MainActor
final class ManualSleeper {
    private struct Waiter {
        let id: Int
        let duration: Duration
        let continuation: CheckedContinuation<Void, any Error>
    }

    private var waiters: [Waiter] = []
    private var requests: [Duration] = []
    private var nextID = 0

    var sleep: TrmnlScreensEditorModel.Sleep {
        { [self] duration in try await wait(duration) }
    }

    func waitingCount(for duration: Duration) -> Int { waiters.filter { $0.duration == duration }.count }
    func requestedCount(for duration: Duration) -> Int { requests.filter { $0 == duration }.count }

    /// Ends every wait of `duration` still going, as the clock reaching it would.
    func finish(_ duration: Duration) {
        let ending = waiters.filter { $0.duration == duration }
        waiters.removeAll { $0.duration == duration }
        for waiter in ending { waiter.continuation.resume() }
    }

    private func wait(_ duration: Duration) async throws {
        let id = nextID
        nextID += 1
        requests.append(duration)
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                waiters.append(Waiter(id: id, duration: duration, continuation: continuation))
            }
        } onCancel: {
            Task { @MainActor in self.cancel(id) }
        }
    }

    private func cancel(_ id: Int) {
        guard let index = waiters.firstIndex(where: { $0.id == id }) else { return }
        waiters.remove(at: index).continuation.resume(throwing: CancellationError())
    }
}
