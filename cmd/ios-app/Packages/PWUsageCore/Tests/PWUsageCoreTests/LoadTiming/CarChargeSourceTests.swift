import Foundation
@testable import PWUsageCore
import Testing

/// A source that mimics a later vehicle sync: it reports its own charge and the person can't edit it.
private struct SyncedChargeSource: CarChargeSource {
    let charge: Double
    var isManual: Bool { false }
    func currentCharge(for car: LoadProfile) -> Double? { car.kind == .car ? charge : nil }
}

@Suite("Car charge source")
struct CarChargeSourceTests {
    private let car = LoadProfile(
        id: "car", name: "Model Y", kind: .car, energyKwh: 30, durationHours: 3,
        carSettings: CarLoadSettings(capacityKwh: 75, initialStateOfCharge: 35,
                                     targetStateOfCharge: 80, chargingLevel: .level2))

    @Test("The manual source reads the saved charge")
    func manualSourceReadsTheSavedCharge() {
        let source = ManualCarChargeSource()
        #expect(source.currentCharge(for: car) == 35)
        let washer = LoadProfile(id: "washer", name: "Wash", kind: .appliance, energyKwh: 2, durationHours: 1.5,
                                 carSettings: nil)
        #expect(source.currentCharge(for: washer) == nil)
    }

    @Test("The manual source is editable by hand")
    func manualSourceIsManual() {
        #expect(ManualCarChargeSource().isManual)
    }

    @Test("A store uses the manual source unless given another")
    @MainActor
    func storeDefaultsToTheManualSource() async {
        let store = await JobsStoreFixture().store
        #expect(store.chargeSource.isManual)
        #expect(store.canEditCharge)
    }

    @Test("A store keeps an injected source and stops hand edits")
    @MainActor
    func storeKeepsAnInjectedSource() async {
        let store = await JobsStoreFixture(chargeSource: SyncedChargeSource(charge: 61)).store
        #expect(!store.chargeSource.isManual)
        #expect(!store.canEditCharge)
    }

    @Test("Syncing saves the source's charge and keeps the target above it")
    @MainActor
    func syncWritesTheStoredCharge() async throws {
        let fixture = await JobsStoreFixture(chargeSource: SyncedChargeSource(charge: 85))
        fixture.store.syncChargesFromSource()
        let car = try #require(fixture.store.profile(id: "car"))
        #expect(car.carSettings?.initialStateOfCharge == 85)
        #expect(car.carSettings?.targetStateOfCharge == 85)
        await fixture.store.waitUntilIdle()
        #expect(await fixture.transport.sentRequests == [.quickEditCharge(id: "car", current: 85, target: nil)])
        #expect(await fixture.transport.jobs.first { $0.id == "car" }?.carSettings?.initialStateOfCharge == 85)
    }

    @Test("Syncing again once the charge matches sends nothing")
    @MainActor
    func syncSendsNothingWhenInStep() async {
        let fixture = await JobsStoreFixture(chargeSource: SyncedChargeSource(charge: 85))
        fixture.store.syncChargesFromSource()
        await fixture.store.waitUntilIdle()
        fixture.store.syncChargesFromSource()
        await fixture.store.waitUntilIdle()
        #expect(await fixture.transport.sentRequests.count == 1)
    }

    @Test("Syncing does nothing for the manual source")
    @MainActor
    func syncIsANoOpForManualSource() async {
        let fixture = await JobsStoreFixture()
        let before = fixture.store.profiles
        fixture.store.syncChargesFromSource()
        await fixture.store.waitUntilIdle()
        #expect(fixture.store.profiles == before)
        #expect(await fixture.transport.sentRequests.isEmpty)
    }

    @Test("Syncing clamps a wild value into 0 to 100")
    @MainActor
    func syncClampsTheSourceValue() async {
        let store = await JobsStoreFixture(chargeSource: SyncedChargeSource(charge: 140)).store
        store.syncChargesFromSource()
        #expect(store.profile(id: "car")?.carSettings?.initialStateOfCharge == 100)
    }
}
