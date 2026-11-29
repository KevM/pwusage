import PWUsageCore
#if DEBUG
    import SwiftUI

    #Preview("Load profiles · starter Jobs") {
        let defaults = PreviewDefaults.suite("LoadProfilesSheetPreview")
        let store = PreviewJobs.store(siteID: "preview-home", defaults: defaults)
        return LoadProfilesSheet(store: store)
    }

    #Preview("Load profiles · accessibility size") {
        let defaults = PreviewDefaults.suite("LoadProfilesSheetAccessibilityPreview")
        let store = PreviewJobs.store(siteID: "preview-home", defaults: defaults)
        return LoadProfilesSheet(store: store)
            .environment(\.dynamicTypeSize, .accessibility3)
    }
#endif
