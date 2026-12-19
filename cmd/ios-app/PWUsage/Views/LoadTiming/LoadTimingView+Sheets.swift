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
            .fullScreenCover(item: $allTrips) { allTripsScreen($0) }
            // The full-screen trips go with the sign-in or home they opened for.
            .onChange(of: coordinator.selectedSiteID) { allTrips = nil }
            .onChange(of: coordinator.requiresSignIn) { _, signedOut in if signedOut { allTrips = nil } }
            .sheet(item: $editingJobDraft) { draft in jobEditorSheet(draft) }
            // One sheet can't close and open another in a single step, so the details sheet only asks, and
            // the solar settings open once it has gone.
            .sheet(item: $detailsSnapshot, onDismiss: openPendingSolarSettings) { snapshot in
                SmartShiftDetailsView(
                    snapshot: snapshot, solarForecast: { await coordinator.solarForecastDiagnostics() },
                    onChoiceChange: { choice in
                        pickedChoice = PickedChoice(jobID: snapshot.jobID, choice: choice)
                    },
                    onOpenSolarSettings: {
                        solarHandoff.request()
                        detailsSnapshot = nil
                    })
            }
    }

    private func openPendingSolarSettings() {
        if solarHandoff.take() { isSolarForecastSheetPresented = true }
    }

    /// The charge sheet for the page's car, opened on the level its card shows.
    func openCarSheet(for car: LoadProfile, shownCharge: Double?) {
        carSheet = SmartShiftCarSheetTarget(id: car.id, shownCharge: shownCharge)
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

    /// Opens every trip of the page's car on a full-screen map. A change made there reaches the page behind it:
    /// the forecast, the trips and, through the usual gate, the stops. An answer that lands after sign-out or a
    /// home switch is dropped by the model.
    func openAllTrips() {
        let siteID = site.id
        let generation = coordinator.siteGeneration
        allTrips = EvTripsModel(
            api: coordinator.evCalendarAPI, siteID: siteID,
            jobID: selectedProfile?.kind == .car ? selectedProfile?.id : nil,
            isCurrent: { [coordinator] in
                coordinator.isCurrentEvSession(siteID: siteID, generation: generation)
            },
            onChanged: { [coordinator] forecast in
                Task {
                    // A new forecast makes the page fetch its trips; forcing them as well would fetch them twice.
                    if let forecast {
                        await coordinator.applyEvCalendarForecast(forecast, generation: generation)
                        await coordinator.refreshEvTripsIfNeeded(force: false)
                    } else {
                        await coordinator.refreshEvTripsIfNeeded(force: true)
                    }
                    await coordinator.refreshEvMapStopsIfNeeded(force: false)
                }
            })
    }

    private func allTripsScreen(_ model: EvTripsModel) -> some View {
        EvTripsScreen(
            model: model, mapStops: coordinator.evMapStops, timeZoneID: tripsTimeZone,
            requestStops: { await coordinator.refreshEvTripsAndMapStopsIfNeeded() },
            onClose: { allTrips = nil })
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
            draft: draft.applyingCalendarDefault(among: profileStore.profiles),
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
