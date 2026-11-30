import BackgroundTasks
import Foundation

/// What retiring a launch needs from a background task, so tests can stand one in.
protocol CompletableBackgroundTask: AnyObject {
    func setTaskCompleted(success: Bool)
}

extension BGTask: CompletableBackgroundTask {}

/// The background tasks that ran on-device layout detection and history onboarding. The server does
/// both now, but iOS may still hold a request an older build scheduled, and launching one for an
/// identifier with no handler crashes. So each stays registered for one more release: a launch
/// completes at once and asks for nothing more, and registration cancels whatever is pending. PR (d)
/// removes this and the identifiers.
@MainActor
enum RetiredBackgroundTasks {
    static let identifiers = ["fm.rodeo.pwusage.solar-layout-detect", "fm.rodeo.pwusage.history-onboarding"]

    /// Call before the app finishes launching, as iOS requires of every registration.
    static func register() {
        for identifier in identifiers {
            BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
                retire(task) { BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier) }
            }
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
        }
    }

    static func retire(_ task: any CompletableBackgroundTask, cancelPending: () -> Void) {
        cancelPending()
        task.setTaskCompleted(success: true)
    }
}
