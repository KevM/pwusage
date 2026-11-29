@testable import PWUsageCore
import Testing

@Suite("Site Jobs snapshot apply")
struct SiteJobsSnapshotApplyTests {
    private func starters() -> SiteJobsSnapshot { SiteJobsSnapshot(jobs: SiteJob.starters()) }

    @Test("Deleting the selected Job selects the first and clears a last EV with no other car")
    func deletingSelectedSelectsFirst() {
        let result = starters().applying(.delete(id: "car"))
        #expect(result.selectedProfileID == "dishwasher")
        #expect(result.lastEVProfileID == nil)
        #expect(result.profiles.map(\.id).contains("car") == false)
    }

    @Test("Deleting the last EV picks another car")
    func deletingLastEVPicksAnotherCar() throws {
        var jobs = SiteJob.starters()
        var second = try #require(jobs.first { $0.id == "car" })
        second.id = "car2"
        second.sortOrder = jobs.count
        second.isSelected = false
        second.isLastEv = false
        jobs.append(second)
        jobs = jobs.map { job in
            var copy = job
            copy.isSelected = job.id == "dishwasher"
            return copy
        }
        let result = SiteJobsSnapshot(jobs: jobs).applying(.delete(id: "car"))
        #expect(result.selectedProfileID == "dishwasher")
        #expect(result.lastEVProfileID == "car2")
    }

    @Test("Selecting a car sets the last EV")
    func selectingCarSetsLastEV() {
        let result = starters().applying(.select(id: "washer")).applying(.select(id: "car"))
        #expect(result.selectedProfileID == "car")
        #expect(result.lastEVProfileID == "car")
    }

    @Test("Selecting an appliance keeps the last EV")
    func selectingApplianceKeepsLastEV() {
        let result = starters().applying(.select(id: "washer"))
        #expect(result.selectedProfileID == "washer")
        #expect(result.lastEVProfileID == "car")
    }

    @Test("A reorder whose IDs don't match is ignored")
    func reorderMismatchIsIgnored() {
        let snapshot = starters()
        #expect(snapshot.applying(.reorder(orderedIDs: ["car", "dryer"])) == snapshot)
        let ids = snapshot.profiles.map(\.id)
        #expect(snapshot.applying(.reorder(orderedIDs: Array(ids.dropLast()) + ["ghost"])) == snapshot)
        #expect(snapshot.applying(.reorder(orderedIDs: ids.reversed())).profiles.map(\.id) == ids.reversed())
    }

    @Test("A quick edit keeps the target at least the current charge")
    func quickEditKeepsTargetAtLeastCurrent() {
        let result = starters().applying(.quickEditCharge(id: "car", current: 90, target: 80))
        let settings = result.profiles.first { $0.id == "car" }?.carSettings
        #expect(settings?.initialStateOfCharge == 90)
        #expect(settings?.targetStateOfCharge == 90)
    }

    @Test("A request for an unknown Job changes nothing, and create and duplicate are not guessed")
    func unknownJobAndNonOptimisticRequestsAreIgnored() {
        let snapshot = starters()
        #expect(snapshot.applying(.delete(id: "ghost")) == snapshot)
        #expect(snapshot.applying(.select(id: "ghost")) == snapshot)
        #expect(snapshot.applying(.duplicate(id: "car")) == snapshot)
    }

    @Test("An update trims the name and verb, and drops an empty symbol")
    func updateTrimsFields() {
        let edit = ProfileEdit(name: "  Bread  ", energyKwh: 3, durationHours: 2, actionVerb: " Bake ", symbol: "  ")
        let job = starters().applying(.update(id: "washer", edit: edit)).profiles.first { $0.id == "washer" }
        #expect(job?.name == "Bread")
        #expect(job?.actionVerb == "Bake")
        #expect(job?.symbol == nil)
        #expect(job?.energyKwh == 3)
    }
}
