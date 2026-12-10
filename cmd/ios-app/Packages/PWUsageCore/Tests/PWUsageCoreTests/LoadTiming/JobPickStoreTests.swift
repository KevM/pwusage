import Foundation
@testable import PWUsageCore
import Testing

@Suite("Job Pick Store Tests")
struct JobPickStoreTests {
    private func makeDefaults() -> UserDefaults {
        let suiteName = "JobPickStoreTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName) ?? .standard
        defaults.removePersistentDomain(forName: suiteName)
        return defaults
    }

    @Test("Nothing is picked until a job is saved")
    func startsEmpty() {
        let picks = JobPickStore(userDefaults: makeDefaults())
        #expect(picks.pick(siteID: "site-1") == nil)
    }

    @Test("A saved pick survives a new store on the same defaults")
    func survivesANewStore() {
        let defaults = makeDefaults()
        JobPickStore(userDefaults: defaults).save("washer", siteID: "site-1")
        #expect(JobPickStore(userDefaults: defaults).pick(siteID: "site-1") == "washer")
    }

    @Test("Each site keeps its own pick")
    func sitesAreSeparate() {
        let picks = JobPickStore(userDefaults: makeDefaults())
        picks.save("washer", siteID: "site-1")
        picks.save("car", siteID: "site-2")
        #expect(picks.pick(siteID: "site-1") == "washer")
        #expect(picks.pick(siteID: "site-2") == "car")
    }

    @Test("removeAll forgets every site")
    func removeAllClearsEverySite() {
        let defaults = makeDefaults()
        defaults.set("keep", forKey: "pwusage.other")
        let picks = JobPickStore(userDefaults: defaults)
        picks.save("washer", siteID: "site-1")
        picks.save("car", siteID: "site-2")
        picks.removeAll()
        #expect(picks.pick(siteID: "site-1") == nil)
        #expect(picks.pick(siteID: "site-2") == nil)
        #expect(defaults.string(forKey: "pwusage.other") == "keep")
    }

    @Test("The key is versioned and per site")
    func keyShape() {
        #expect(JobPickStore.key(siteID: "abc") == "pwusage.smartShiftJob.v1.abc")
    }
}
