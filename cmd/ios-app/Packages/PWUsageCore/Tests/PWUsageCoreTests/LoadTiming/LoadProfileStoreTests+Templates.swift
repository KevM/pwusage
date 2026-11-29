import Foundation
@testable import PWUsageCore
import Testing

extension LoadProfileStoreTests {
    @Test("Adding a job stores its size and verb")
    @MainActor
    func addProfileStoresSizeAndVerb() async throws {
        let store = await JobsStoreFixture().store
        let added = try await store.addProfile(NewProfile(
            name: " Hot tub ", kind: .custom, energyKwh: 20, durationHours: 4, size: .large, actionVerb: "Heat"))
        #expect(added.name == "Hot tub")
        #expect(added.size == .large)
        #expect(added.actionVerb == "Heat")
        #expect(UUID(uuidString: added.id) != nil)
        #expect(store.profile(id: added.id)?.size == .large)
    }

    @Test("A size on a non-custom job is rejected")
    @MainActor
    func addProfileRejectsSizeOnNonCustomJobs() async {
        let store = await JobsStoreFixture().store
        await #expect(throws: LoadProfileError.invalidProfile) {
            try await store.addProfile(NewProfile(name: "Dishes", kind: .appliance, energyKwh: 5, durationHours: 2,
                                                  size: .small))
        }
    }

    @Test("A blank verb is stored as nothing")
    @MainActor
    func blankVerbIsStoredAsNil() async throws {
        let store = await JobsStoreFixture().store
        let added = try await store.addProfile(NewProfile(
            name: "Oven", kind: .custom, energyKwh: 3, durationHours: 1, actionVerb: "  "))
        #expect(added.actionVerb == nil)
    }

    @Test("A custom job without a size stays valid")
    @MainActor
    func customJobWithoutSizeStaysValid() async throws {
        let store = await JobsStoreFixture().store
        #expect(store.profile(id: "custom-example")?.size == nil)
        try store.editProfile(id: "custom-example", edit: ProfileEdit(
            name: "Bake bread", energyKwh: 21, durationHours: 4))
        #expect(store.profile(id: "custom-example")?.energyKwh == 21)
    }

    @Test("Editing keeps or sets the size and verb")
    @MainActor
    func editProfileUpdatesSizeAndVerb() async throws {
        let store = await JobsStoreFixture().store
        let added = try await store.addProfile(NewProfile(
            name: "Oven", kind: .custom, energyKwh: 6, durationHours: 2, size: .medium))
        try store.editProfile(id: added.id, edit: ProfileEdit(
            energyKwh: 20, durationHours: 4, size: .large, actionVerb: "Bake"))
        #expect(store.profile(id: added.id)?.size == .large)
        #expect(store.profile(id: added.id)?.actionVerb == "Bake")
        try store.editProfile(id: added.id, edit: ProfileEdit(energyKwh: 22, durationHours: 4))
        #expect(store.profile(id: added.id)?.size == .large)
        #expect(store.profile(id: added.id)?.actionVerb == "Bake")
    }

    @Test("Duplicating keeps the size and verb")
    @MainActor
    func duplicateKeepsSizeAndVerb() async throws {
        let store = await JobsStoreFixture().store
        let added = try await store.addProfile(NewProfile(
            name: "Oven", kind: .custom, energyKwh: 6, durationHours: 2, size: .medium, actionVerb: "Bake"))
        try await store.duplicateProfile(id: added.id)
        let copy = try #require(store.profiles.first { $0.name == "Oven copy" })
        #expect(copy.size == .medium)
        #expect(copy.actionVerb == "Bake")
    }

    @Test("An edit can turn a sized job back into an exact one")
    @MainActor
    func editProfileCanClearTheSize() async throws {
        let store = await JobsStoreFixture().store
        let added = try await store.addProfile(NewProfile(
            name: "Oven", kind: .custom, energyKwh: 20, durationHours: 4, size: .large, actionVerb: "Bake"))
        try store.editProfile(id: added.id, edit: ProfileEdit(
            energyKwh: 22, durationHours: 3.5, size: nil, updatesSize: true))
        #expect(store.profile(id: added.id)?.size == nil)
        #expect(store.profile(id: added.id)?.energyKwh == 22)
        #expect(store.profile(id: added.id)?.actionVerb == "Bake")
        try store.editProfile(id: added.id, edit: ProfileEdit(energyKwh: 23, durationHours: 3.5))
        #expect(store.profile(id: added.id)?.size == nil)
    }

    @Test("A job's symbol is stored, edited, duplicated and trimmed")
    @MainActor
    func symbolIsStoredEditedAndDuplicated() async throws {
        let store = await JobsStoreFixture().store
        let added = try await store.addProfile(NewProfile(
            name: "Hot tub", kind: .custom, energyKwh: 20, durationHours: 4, symbol: " bathtub.fill "))
        #expect(added.symbol == "bathtub.fill")
        try store.editProfile(id: added.id, edit: ProfileEdit(energyKwh: 20, durationHours: 4, symbol: "flame.fill"))
        #expect(store.profile(id: added.id)?.symbol == "flame.fill")
        try store.editProfile(id: added.id, edit: ProfileEdit(energyKwh: 21, durationHours: 4))
        #expect(store.profile(id: added.id)?.symbol == "flame.fill")
        try await store.duplicateProfile(id: added.id)
        #expect(store.profiles.first { $0.name == "Hot tub copy" }?.symbol == "flame.fill")
        let blank = try await store.addProfile(NewProfile(
            name: "Oven", kind: .custom, energyKwh: 3, durationHours: 1, symbol: "  "))
        #expect(blank.symbol == nil)
    }

    @Test("Adding the same template twice makes two independent jobs")
    @MainActor
    func addingTheSameTemplateTwiceMakesTwoJobs() async throws {
        let store = await JobsStoreFixture().store
        let template = try #require(JobTemplates.all.first { $0.id == "dishwasher" })
        let first = try await store.addProfile(template.draft.newProfile)
        let second = try await store.addProfile(template.draft.newProfile)
        #expect(first.id != second.id)
        #expect(store.profiles.filter { $0.name == "Wash the dishes" }.count == 3)
        #expect(first.actionVerb == nil)
    }

    @Test("A template can be added when no jobs are left")
    @MainActor
    func addsFromEmptyStore() async throws {
        let fixture = await JobsStoreFixture(server: [])
        let template = try #require(JobTemplates.all.first { $0.id == "ev" })
        let added = try await fixture.store.addProfile(template.draft.newProfile)
        #expect(fixture.store.profiles.map(\.id) == [added.id])
        #expect(await fixture.transport.jobs.map(\.id) == [added.id])
    }
}
