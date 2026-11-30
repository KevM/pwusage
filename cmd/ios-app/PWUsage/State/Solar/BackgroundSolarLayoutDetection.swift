import BackgroundTasks
import Foundation
import os
import OSLog
import PWUsageCore

protocol BackgroundLayoutDetectingTask: AnyObject {
    var expirationHandler: (() -> Void)? { get set }
    func setTaskCompleted(success: Bool)
}

extension BGTask: BackgroundLayoutDetectingTask {}

@MainActor
enum BackgroundSolarLayoutDetection {
    static let identifier = "fm.rodeo.pwusage.solar-layout-detect"
    private static var runner: SolarLayoutDetectionRunner?
    private static var dueScope: (@Sendable () async -> SolarForecastSiteScope?)?

    @MainActor
    static func defaultScope(userDefaults: UserDefaults = .standard) -> SolarForecastSiteScope? {
        guard let account = userDefaults.string(forKey: PWUsageAppModel.accountScopeDefaultsKey),
              let site = userDefaults.string(forKey: PWUsageAppModel.selectedSiteDefaultsKey),
              !account.isEmpty, !site.isEmpty else {
            return nil
        }
        return SolarForecastSiteScope(accountScopeID: account, siteID: site)
    }

    static func configure(
        runner: SolarLayoutDetectionRunner,
        dueScope: (@Sendable () async -> SolarForecastSiteScope?)? = nil
    ) {
        self.runner = runner
        self.dueScope = dueScope ?? { @MainActor in defaultScope() }
        runner.onRecordSaved = { [weak runner] scope in
            guard let runner else { return }
            Task {
                let record = try? await runner.records.record(scope: scope)
                schedule(nextDue: record.flatMap(SolarLayoutDetectionSchedule.nextDue))
            }
        }
    }

    static func request(nextDue: Date) -> BGProcessingTaskRequest {
        let request = BGProcessingTaskRequest(identifier: identifier)
        request.requiresNetworkConnectivity = true
        request.requiresExternalPower = false
        request.earliestBeginDate = nextDue
        return request
    }

    static func schedule(nextDue: Date?) {
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
        guard let nextDue else { return }
        do {
            try BGTaskScheduler.shared.submit(request(nextDue: nextDue))
        } catch {
            Logger(subsystem: "fm.rodeo.pwusage", category: "solar-background")
                .debug("Background layout detection could not be scheduled")
        }
    }

    /// The server finds the layout now, so a launch of this task does nothing and asks for no more.
    /// The identifier stays registered: iOS may still hold a request from an older build, and an
    /// unregistered identifier crashes the launch. The detector and this task go away together.
    static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
            retire(task: task)
        }
    }

    static func retire(
        task: any BackgroundLayoutDetectingTask, reschedule: (Date?) -> Void = { schedule(nextDue: $0) }
    ) {
        reschedule(nil)
        task.setTaskCompleted(success: true)
    }

    @discardableResult
    static func handleLaunch(
        task: any BackgroundLayoutDetectingTask,
        runner: SolarLayoutDetectionRunner,
        records: SolarLayoutRecordStore,
        dueScope: @escaping @Sendable () async -> SolarForecastSiteScope?,
        reschedule: @escaping (Date?) -> Void = { schedule(nextDue: $0) }
    ) -> Task<Void, Never> {
        let gate = CompletionGate(task: task)
        let work = Task { @MainActor in
            guard let scope = await dueScope() else {
                gate.complete(false)
                return
            }
            let record = await runner.runIfDue(scope: scope)
            let reRead = try? await records.record(scope: scope)
            reschedule(reRead.flatMap(SolarLayoutDetectionSchedule.nextDue))
            gate.complete(record != nil)
        }
        task.expirationHandler = {
            Task { @MainActor in
                runner.cancel()
                work.cancel()
                if let scope = await dueScope() {
                    let reRead = try? await records.record(scope: scope)
                    reschedule(reRead.flatMap(SolarLayoutDetectionSchedule.nextDue))
                }
                gate.complete(false)
            }
        }
        return work
    }

    @MainActor
    static func scheduleSelectedRecordIfDue(
        reschedule: (Date?) -> Void = { schedule(nextDue: $0) }
    ) async {
        guard let dueScope, let scope = await dueScope() else { return }
        await schedule(scope: scope, reschedule: reschedule)
    }

    @MainActor
    static func schedule(
        scope: SolarForecastSiteScope,
        reschedule: (Date?) -> Void = { schedule(nextDue: $0) }
    ) async {
        let store = runner?.records ?? .shared
        let record = try? await store.record(scope: scope)
        reschedule(record.flatMap(SolarLayoutDetectionSchedule.nextDue))
    }
}

final class CompletionGate: @unchecked Sendable {
    private let isCompleted = OSAllocatedUnfairLock(initialState: false)
    private let task: any BackgroundLayoutDetectingTask

    init(task: any BackgroundLayoutDetectingTask) {
        self.task = task
    }

    func complete(_ success: Bool) {
        let shouldComplete = isCompleted.withLock { completed -> Bool in
            if completed { return false }
            completed = true
            return true
        }
        guard shouldComplete else { return }
        task.setTaskCompleted(success: success)
    }
}
