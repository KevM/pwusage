import PWUsageCore
import SwiftUI

/// The sheets the page opens, and the editor behind "Edit <job>".
extension LoadTimingView {
    func presentingSheets(_ content: some View) -> some View {
        content
            .sheet(isPresented: $isProfileSheetPresented) {
                LoadProfilesSheet(store: profileStore)
            }
            .sheet(item: $carSheet, onDismiss: refreshCalendarForecast) { target in
                CarQuickEditSheet(store: profileStore, carID: target.id, shownCharge: target.shownCharge)
            }
            .sheet(isPresented: $isSolarForecastSheetPresented) {
                SolarForecastSettingsSheet(coordinator: coordinator, site: site)
            }
            .sheet(isPresented: $isCalendarSettingsPresented) { calendarSettingsSheet }
            .sheet(isPresented: $isTripsSheetPresented) { tripsMapSheet }
            .sheet(item: $editingJobDraft) { draft in jobEditorSheet(draft) }
            // One sheet can't close and open another in a single step, so the details sheet only asks, and
            // the solar settings open once it has gone.
            .sheet(item: $detailsSnapshot, onDismiss: openPendingSolarSettings) { snapshot in
                let jobID = selectedProfile?.id ?? ""
                SmartShiftDetailsView(
                    snapshot: snapshot, solarForecast: { await coordinator.solarForecastDiagnostics() },
                    onChoiceChange: { choice in
                        pickedChoice = PickedChoice(jobID: jobID, choice: choice)
                    },
                    onOpenSolarSettings: {
                        isSolarSettingsPending = true
                        detailsSnapshot = nil
                    })
            }
    }

    private func openPendingSolarSettings() {
        guard isSolarSettingsPending else { return }
        isSolarSettingsPending = false
        isSolarForecastSheetPresented = true
    }

    /// The charge sheet for the page's car, opened on the level its card shows.
    func openCarSheet(for car: LoadProfile, shownCharge: Double?) {
        carSheet = CarSheetTarget(id: car.id, shownCharge: shownCharge)
    }

    private var calendarSettingsSheet: some View {
        NavigationStack {
            EvCalendarSettingsView(coordinator: coordinator, siteID: site.id)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { isCalendarSettingsPresented = false }
                    }
                }
        }
    }

    private var tripsMapSheet: some View {
        NavigationStack {
            EvTripsMapSection(
                api: coordinator.evCalendarAPI,
                siteID: site.id,
                focusedVehicleJobID: selectedProfile?.kind == .car ? selectedProfile?.id : nil
            ) { updated in
                // A change made in the list reaches the page's trips too, so they must be fetched again.
                Task {
                    await coordinator.applyEvCalendarForecast(updated)
                    await coordinator.refreshEvTripsIfNeeded(force: true)
                }
            }
            .navigationTitle("Upcoming Trips")
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { isTripsSheetPresented = false }
                }
            }
        }
    }

    // MARK: - Edit a job

    func openJobEditor() {
        guard let job = selectedProfile else {
            isProfileSheetPresented = true
            return
        }
        jobEditorError = nil
        editingJobDraft = ProfileDraft(profile: job)
    }

    private func jobEditorSheet(_ draft: ProfileDraft) -> some View {
        ProfileEditorSheet(
            draft: draft,
            isSaving: false,
            errorMessage: $jobEditorError,
            onCancel: { editingJobDraft = nil },
            onSave: saveJobDraft
        )
    }

    private func saveJobDraft(_ draft: ProfileDraft) {
        guard draft.isValid, let id = draft.id else {
            jobEditorError = "Enter a name and valid job settings."
            return
        }
        do {
            try profileStore.editProfile(id: id, edit: ProfileEdit(
                name: draft.name, energyKwh: draft.energyKwh, durationHours: draft.durationHours,
                carSettings: draft.carSettings, size: draft.size, actionVerb: draft.actionVerb,
                symbol: draft.symbol, updatesSize: draft.kind == .custom))
            editingJobDraft = nil
            refreshCalendarForecast()
        } catch {
            jobEditorError = LoadProfileStore.message(for: error)
        }
    }
}
