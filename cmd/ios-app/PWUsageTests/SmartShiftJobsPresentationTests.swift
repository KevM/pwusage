@testable import PWUsage
import PWUsageCore
import Testing

struct SmartShiftJobsPresentationTests {
    @Test func noticeMapsEveryLoadState() {
        #expect(SmartShiftJobsNotice.from(.loading) == .none)
        #expect(SmartShiftJobsNotice.from(.loaded) == .none)
        #expect(SmartShiftJobsNotice.from(.showingCached) == .offline)
        #expect(SmartShiftJobsNotice.from(.failed) == .unavailable)
    }

    @Test func noticeCopyIsTheVoiceApprovedText() {
        #expect(SmartShiftJobsNotice.offlineMessage == "Showing saved jobs. Changes need a connection.")
        #expect(SmartShiftJobsNotice.unavailableTitle == "Can't load your jobs")
    }
}
