@testable import PWUsageCore
import Testing

@Suite("Jobs sync state")
struct JobsSyncStateTests {
    private func makeState() -> JobsSyncState {
        JobsSyncState(confirmed: SiteJobsSnapshot(jobs: SiteJob.starters()))
    }

    private func carInitial(_ snapshot: SiteJobsSnapshot?) -> Double? {
        snapshot?.profiles.first { $0.id == "car" }?.carSettings?.initialStateOfCharge
    }

    @Test("An optimistic edit shows immediately and leaves the confirmed list alone")
    func optimisticEditShowsImmediately() {
        var state = makeState()
        state.enqueue(.quickEditCharge(id: "car", current: 30, target: nil))
        #expect(carInitial(state.displayed) == 30)
        #expect(carInitial(state.confirmed) == 20)
    }

    @Test("Rapid quick-edit taps collapse into one pending request")
    func quickEditTapsCollapse() {
        var state = makeState()
        state.enqueue(.quickEditCharge(id: "car", current: 25, target: nil))
        state.enqueue(.quickEditCharge(id: "car", current: 30, target: nil))
        state.enqueue(.quickEditCharge(id: "car", current: 35, target: nil))
        #expect(state.pending.count == 1)
        #expect(state.pending.first?.request == .quickEditCharge(id: "car", current: 35, target: nil))
    }

    @Test("A collapse keeps the older value for a field the newer tap leaves out")
    func collapseKeepsOlderField() {
        var state = makeState()
        state.enqueue(.quickEditCharge(id: "car", current: 25, target: nil))
        state.enqueue(.quickEditCharge(id: "car", current: nil, target: 70))
        #expect(state.pending.first?.request == .quickEditCharge(id: "car", current: 25, target: 70))
    }

    @Test("A collapse keeps a target the older tap lifted")
    func collapseKeepsLiftedTarget() {
        var jobs = SiteJob.starters()
        jobs[0].carSettings?.targetStateOfCharge = 70
        var state = JobsSyncState(confirmed: SiteJobsSnapshot(jobs: jobs))
        state.enqueue(.quickEditCharge(id: "car", current: 80, target: nil))
        let liftedTarget = state.displayed?.profiles.first { $0.id == "car" }?.carSettings?.targetStateOfCharge
        state.enqueue(.quickEditCharge(id: "car", current: 30, target: nil))
        #expect(liftedTarget == 80)
        #expect(state.pending.count == 1)
        #expect(state.pending.first?.request == .quickEditCharge(id: "car", current: 30, target: 80))
        let shown = state.displayed?.profiles.first { $0.id == "car" }?.carSettings
        #expect(shown?.initialStateOfCharge == 30)
        #expect(shown?.targetStateOfCharge == 80)
    }

    @Test("An operation after the quick edit stops a later one collapsing into it")
    func laterOperationBlocksCollapse() {
        var state = makeState()
        state.enqueue(.quickEditCharge(id: "car", current: 25, target: nil))
        state.enqueue(.select(id: "washer"))
        state.enqueue(.quickEditCharge(id: "car", current: 30, target: nil))
        #expect(state.pending.count == 3)
    }

    @Test("A quick edit already in flight is not collapsed into")
    func inFlightEditIsNotCollapsed() {
        var state = makeState()
        state.enqueue(.quickEditCharge(id: "car", current: 25, target: nil))
        _ = state.nextToSend()
        state.enqueue(.quickEditCharge(id: "car", current: 30, target: nil))
        #expect(state.pending.count == 2)
    }

    @Test("A late reply does not overwrite newer taps")
    func lateReplyDoesNotOverwriteNewerTaps() {
        var state = makeState()
        let first = state.enqueue(.quickEditCharge(id: "car", current: 25, target: nil))
        _ = state.nextToSend()
        state.enqueue(.quickEditCharge(id: "car", current: 30, target: nil))

        var server = SiteJob.starters()
        server[0].carSettings?.initialStateOfCharge = 25
        state.succeeded(first, jobs: server)

        #expect(carInitial(state.displayed) == 30)
        #expect(carInitial(state.confirmed) == 25)
        #expect(state.pending.count == 1)
    }

    @Test("A failure rolls back and drops later requests for the same Job")
    func failureRollsBackAndDropsDependents() {
        var state = makeState()
        let edit = ProfileEdit(energyKwh: 30, durationHours: 3, carSettings: nil)
        let first = state.enqueue(.update(id: "car", edit: edit))
        _ = state.nextToSend()
        state.enqueue(.quickEditCharge(id: "car", current: 50, target: nil))
        state.enqueue(.select(id: "washer"))

        state.failed(first)

        #expect(state.pending.map(\.request) == [.select(id: "washer")])
        let displayedCar = state.displayed?.profiles.first { $0.id == "car" }
        #expect(displayedCar == state.confirmed?.profiles.first { $0.id == "car" })
    }

    @Test("A reply for a request that is no longer pending is ignored")
    func replyForUnknownRequestIsIgnored() {
        var state = makeState()
        let first = state.enqueue(.select(id: "washer"))
        _ = state.nextToSend()
        state.failed(first)
        let before = state
        state.succeeded(first, jobs: Array(SiteJob.starters().prefix(2)))
        #expect(state == before)
        #expect(state.confirmed?.profiles.count == 6)
    }

    @Test("Only one request is in flight at a time")
    func oneInFlightAtATime() {
        var state = makeState()
        let first = state.enqueue(.select(id: "washer"))
        state.enqueue(.select(id: "dryer"))
        #expect(state.nextToSend()?.id == first)
        #expect(state.nextToSend() == nil)
        state.succeeded(first, jobs: SiteJob.starters())
        #expect(state.nextToSend()?.request == .select(id: "dryer"))
    }

    @Test("A fetch is ignored while requests are pending and taken otherwise")
    func fetchIgnoredWhilePending() {
        var state = makeState()
        let other = Array(SiteJob.starters().prefix(2))
        state.enqueue(.select(id: "washer"))
        #expect(state.fetched(other) == false)
        #expect(state.confirmed?.profiles.count == 6)

        var idle = makeState()
        let accepted = idle.fetched(other)
        #expect(accepted)
        #expect(idle.confirmed?.profiles.count == 2)
    }
}
