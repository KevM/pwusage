import Combine
import Foundation
@testable import PWUsageCore
import Testing

extension LoadProfileStoreTests {
    @Test("Adds a second car with its own battery size")
    @MainActor
    func createsASecondCarWithItsOwnCapacity() async throws {
        let fixture = await JobsStoreFixture()
        let small = CarLoadSettings(capacityKwh: 40, initialStateOfCharge: 30,
                                    targetStateOfCharge: 80, chargingLevel: .level1)
        let created = try await fixture.store.createCarProfile(name: "  Leaf ", settings: small)
        #expect(created.kind == .car)
        #expect(created.name == "Leaf")
        #expect(UUID(uuidString: created.id) != nil)
        #expect(created.energyKwh > 0)
        #expect(created.durationHours > 0)
        #expect(fixture.store.profile(id: "car")?.carSettings?.capacityKwh == 60)
        #expect(fixture.store.profile(id: created.id)?.carSettings?.capacityKwh == 40)
        #expect(fixture.store.profiles.last?.id == created.id)
    }

    @Test("Duplicates a job right after its source with a copy name")
    @MainActor
    func duplicateInsertsAfterSourceWithCopyName() async throws {
        let fixture = await JobsStoreFixture()
        let store = fixture.store
        try await store.duplicateProfile(id: "car")
        let copy = try #require(store.profiles.dropFirst().first)
        #expect(copy.id != "car")
        #expect(UUID(uuidString: copy.id) != nil)
        #expect(copy.name == "Charge the car copy")
        #expect(copy.kind == .car)
        #expect(copy.carSettings == store.profile(id: "car")?.carSettings)
        await #expect(throws: LoadProfileError.profileNotFound) { try await store.duplicateProfile(id: "missing") }
    }

    @Test("Renames any kind of job")
    @MainActor
    func renamesAnyJob() async throws {
        let store = await JobsStoreFixture().store
        try store.editProfile(id: "dishwasher", edit: ProfileEdit(
            name: "Dishwasher (garage)", energyKwh: 5, durationHours: 2))
        #expect(store.profile(id: "dishwasher")?.name == "Dishwasher (garage)")
        let car = try #require(store.profile(id: "car"))
        try store.editProfile(id: "car", edit: ProfileEdit(
            name: " Model Y ", energyKwh: car.energyKwh, durationHours: car.durationHours,
            carSettings: car.carSettings))
        #expect(store.profile(id: "car")?.name == "Model Y")
    }

    @Test("Rejects a blank name for any job")
    @MainActor
    func rejectsBlankNames() async throws {
        let store = await JobsStoreFixture().store
        let settings = try #require(store.profile(id: "car")?.carSettings)
        await #expect(throws: LoadProfileError.invalidProfile) {
            try await store.createCarProfile(name: "   ", settings: settings)
        }
        #expect(throws: LoadProfileError.invalidProfile) {
            try store.editProfile(id: "dishwasher", edit: ProfileEdit(name: " ", energyKwh: 5, durationHours: 2))
        }
    }

    @Test("Updates a car's charge in 5% steps and saves it")
    @MainActor
    func updateCarChargeSavesAndRecomputesEstimate() async throws {
        let fixture = await JobsStoreFixture()
        try fixture.store.updateCarCharge(id: "car", current: 37, target: nil)
        let car = try #require(fixture.store.profile(id: "car"))
        #expect(car.carSettings?.initialStateOfCharge == 35)
        #expect(car.carSettings?.targetStateOfCharge == 80)
        #expect(car.energyKwh == 60 * 45 / 100)
        await fixture.store.waitUntilIdle()
        let saved = await fixture.transport.jobs.first { $0.id == "car" }
        #expect(saved?.carSettings?.initialStateOfCharge == 35)
    }

    @Test("A full car keeps a valid job")
    @MainActor
    func fullCarStaysValid() async throws {
        let store = await JobsStoreFixture().store
        try store.updateCarCharge(id: "car", current: 100, target: 100)
        #expect(store.profile(id: "car")?.carSettings?.initialStateOfCharge == 100)
        #expect(store.profile(id: "car")?.carSettings?.targetStateOfCharge == 100)
    }

    @Test("Charge updates reject unknown and non-car jobs")
    @MainActor
    func updateCarChargeRejectsOtherJobs() async {
        let store = await JobsStoreFixture().store
        #expect(throws: LoadProfileError.invalidProfile) {
            try store.updateCarCharge(id: "dishwasher", current: 10, target: nil)
        }
        #expect(throws: LoadProfileError.profileNotFound) {
            try store.updateCarCharge(id: "missing", current: 10, target: nil)
        }
    }

    @Test("The last-used EV follows selection of cars only")
    @MainActor
    func lastEVFollowsSelectionOfCars() async throws {
        let store = await JobsStoreFixture().store
        let leaf = try await store.createCarProfile(
            name: "Leaf", settings: #require(store.profile(id: "car")?.carSettings))
        try store.selectProfile(id: leaf.id)
        #expect(store.lastEVProfileID == leaf.id)
        try store.selectProfile(id: "dishwasher")
        #expect(store.lastEVProfileID == leaf.id)
        #expect(store.carProfiles.map(\.id) == ["car", leaf.id])
    }

    @Test("Deleting the last-used EV falls back to another car, then to nothing")
    @MainActor
    func deletingLastEVFallsBackToAnotherCar() async throws {
        let store = await JobsStoreFixture().store
        let leaf = try await store.createCarProfile(
            name: "Leaf", settings: #require(store.profile(id: "car")?.carSettings))
        try store.selectProfile(id: leaf.id)
        try store.deleteProfile(id: leaf.id)
        #expect(store.lastEVProfileID == "car")
        try store.deleteProfile(id: "car")
        #expect(store.lastEVProfileID == nil)
        #expect(store.carProfiles.isEmpty)
        await store.waitUntilIdle()
        #expect(store.lastEVProfileID == nil)
    }

    @Test("A car that is already at its target can still be added")
    @MainActor
    func createsACarAlreadyAtItsTarget() async throws {
        let store = await JobsStoreFixture().store
        let full = CarLoadSettings(capacityKwh: 75, initialStateOfCharge: 100,
                                   targetStateOfCharge: 100, chargingLevel: .level2)
        let created = try await store.createCarProfile(name: "Model Y", settings: full)
        #expect(created.carSettings == full)
        #expect(created.energyKwh > 0)
        #expect(created.durationHours > 0)
        #expect(store.profile(id: created.id)?.carSettings == full)
    }

    @Test("A new car keeps the glyph picked for it")
    @MainActor
    func createCarProfileKeepsTheSymbol() async throws {
        let store = await JobsStoreFixture().store
        let settings = try #require(store.profile(id: "car")?.carSettings)
        let withGlyph = try await store.createCarProfile(name: "Leaf", settings: settings, symbol: "bolt.car.fill")
        #expect(withGlyph.symbol == "bolt.car.fill")
        #expect(try await store.createCarProfile(name: "Bolt", settings: settings).symbol == nil)
    }
}

extension LoadProfileStoreTests {
    @Test("Setting a car's charge to what it already is sends nothing")
    @MainActor
    func unchangedChargeUpdateIsANoOp() async throws {
        let fixture = await JobsStoreFixture()
        var publishes = 0
        let subscription = fixture.store.$profiles.dropFirst().sink { _ in publishes += 1 }
        try fixture.store.updateCarCharge(id: "car", current: 20, target: 80)
        await fixture.store.waitUntilIdle()
        #expect(publishes == 0)
        #expect(await fixture.transport.sentRequests.isEmpty)
        try fixture.store.updateCarCharge(id: "car", current: 25, target: nil)
        await fixture.store.waitUntilIdle()
        #expect(publishes == 1)
        subscription.cancel()
    }
}
