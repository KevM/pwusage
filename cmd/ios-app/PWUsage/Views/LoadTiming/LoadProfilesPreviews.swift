import PWUsageCore
#if DEBUG
    import SwiftUI

    #Preview("Load profiles · built-ins and custom") {
        let defaults = PreviewDefaults.suite("LoadProfilesSheetPreview")
        let store = PreviewJobs.store(siteID: "preview-home", defaults: defaults)
        Task {
            let heater = NewProfile(name: "Workshop heater", kind: .custom, energyKwh: 6, durationHours: 2)
            let pump = NewProfile(name: "Garden pump", kind: .custom, energyKwh: 1.5, durationHours: 0.5)
            _ = try? await store.addProfile(heater)
            _ = try? await store.addProfile(pump)
        }
        return LoadProfilesSheet(store: store)
    }

    #Preview("Load profiles · accessibility size") {
        let defaults = PreviewDefaults.suite("LoadProfilesSheetAccessibilityPreview")
        let store = PreviewJobs.store(siteID: "preview-home", defaults: defaults)
        Task {
            let heater = NewProfile(name: "Workshop heater", kind: .custom, energyKwh: 6, durationHours: 2)
            let pump = NewProfile(name: "Garden pump", kind: .custom, energyKwh: 1.5, durationHours: 0.5)
            _ = try? await store.addProfile(heater)
            _ = try? await store.addProfile(pump)
        }
        return LoadProfilesSheet(store: store)
            .environment(\.dynamicTypeSize, .accessibility3)
    }
#endif
