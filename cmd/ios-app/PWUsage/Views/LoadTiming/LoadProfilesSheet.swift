import PWUsageCore
import SwiftUI
import UIKit

struct LoadProfilesSheet: View {
    @ObservedObject var store: LoadProfileStore
    @Environment(\.dismiss) var dismiss
    @Environment(\.dynamicTypeSize) var dynamicTypeSize

    @State var draft: ProfileDraft?
    @State var isChoosingTemplate = false
    @State var pendingDeletion: LoadProfile?
    @State var validationMessage: String?
    /// True while an awaited create or duplicate is in flight, so a second tap can't submit it again.
    @State var isSaving = false
    /// Why the editor's last save failed; shown over the editor, which stays open with the draft.
    @State var editorError: String?
    /// Bumped each time the editor goes away, so a save that finishes later only closes the editor it
    /// came from, never one opened since.
    @State var editorGeneration = 0

    var body: some View {
        NavigationStack {
            List {
                Section("Jobs") {
                    ForEach(store.profiles) { profile in
                        profileRow(profile)
                    }
                    .onMove { offsets, destination in
                        store.moveProfiles(fromOffsets: offsets, toOffset: destination)
                    }
                    Button {
                        isChoosingTemplate = true
                    } label: {
                        Label("Add a Job", systemImage: "plus.circle.fill")
                    }
                    .accessibilityHint("Starts from a template such as a car, dishwasher or custom job")
                }

                Section {
                    SmartShiftJobsOfflineNote(store: store)
                    Text("Tap a job to use it in Smart Shift, or tap the pencil to edit its settings.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .navigationTitle("Jobs")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    EditButton()
                }
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .navigationDestination(isPresented: $isChoosingTemplate) {
                JobTemplatePicker { template in
                    isChoosingTemplate = false
                    editorError = nil
                    draft = template
                }
            }
            .sheet(item: $draft, onDismiss: editorDismissed, content: editor)
            .confirmationDialog(
                "Delete \(pendingDeletion?.name ?? "this job")?",
                isPresented: Binding(
                    get: { pendingDeletion != nil },
                    set: { if !$0 { pendingDeletion = nil } }
                ),
                titleVisibility: .visible
            ) {
                Button("Delete Job", role: .destructive) {
                    guard let profile = pendingDeletion else { return }
                    do {
                        try store.deleteProfile(id: profile.id)
                        pendingDeletion = nil
                    } catch {
                        validationMessage = message(for: error)
                    }
                }
                Button("Cancel", role: .cancel) { pendingDeletion = nil }
            } message: {
                Text("This removes the job for everyone on this home.")
            }
            .jobsErrorAlert(store)
            .alert("Couldn’t update jobs", isPresented: Binding(
                get: { validationMessage != nil },
                set: { if !$0 { validationMessage = nil } }
            )) {
                Button("OK", role: .cancel) { validationMessage = nil }
            } message: {
                Text(validationMessage ?? "Check the job settings and try again.")
            }
        }
    }

    @ViewBuilder
    func profileRow(_ profile: LoadProfile) -> some View {
        let isSelected = store.selectedProfileID == profile.id
        HStack(alignment: .center, spacing: 8) {
            Button {
                selectAndDismiss(profile)
            } label: {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: JobGlyphs.symbol(for: profile))
                        .foregroundStyle(.tint)
                        .frame(width: 28, height: 28)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 6) {
                            Text(profile.name)
                                .font(.body.weight(.medium))
                                .foregroundStyle(.primary)
                                .fixedSize(horizontal: false, vertical: true)
                            if isSelected {
                                Image(systemName: "checkmark")
                                    .font(.caption.weight(.bold))
                                    .foregroundStyle(.tint)
                                    .accessibilityLabel("Selected")
                            }
                        }
                        Text(profileSummary(profile))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(profileAccessibilitySummary(profile))
            .accessibilityHint("Switch Smart Shift to this job")

            profileRowActions(profile)
        }
        .padding(.vertical, dynamicTypeSize.isAccessibilitySize ? 5 : 1)
    }

    @ViewBuilder
    private func profileRowActions(_ profile: LoadProfile) -> some View {
        Button {
            editorError = nil
            draft = ProfileDraft(profile: profile)
        } label: {
            Image(systemName: "pencil")
                .frame(minWidth: 36, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(.tint)
        .accessibilityLabel("Edit \(profile.name)")

        Menu {
            Button("Edit") {
                editorError = nil
                draft = ProfileDraft(profile: profile)
            }
            Button("Duplicate") { duplicate(profile) }
                .disabled(isSaving)
            Button("Delete", role: .destructive) { pendingDeletion = profile }
        } label: {
            Image(systemName: "ellipsis")
                .frame(minWidth: 36, minHeight: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("More actions for \(profile.name)")
    }

    private func selectAndDismiss(_ profile: LoadProfile) {
        do {
            try store.selectProfile(id: profile.id)
            dismiss()
        } catch {
            validationMessage = message(for: error)
        }
    }

    func editorDismissed() { editorGeneration += 1 }

    func editor(_ value: ProfileDraft) -> some View {
        ProfileEditorSheet(
            draft: value.applyingCalendarDefault(among: store.profiles),
            isSaving: isSaving,
            errorMessage: $editorError,
            onCancel: { draft = nil },
            onSave: save
        )
    }

    func save(_ draft: ProfileDraft) {
        guard draft.isValid else {
            editorError = draft.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? "Enter a name for this job."
                : "Energy and duration must be greater than zero. Check the car charge settings too."
            return
        }
        guard !isSaving else { return }
        isSaving = true
        let generation = editorGeneration
        Task {
            defer { isSaving = false }
            do {
                let savedID: String
                if let id = draft.id {
                    try store.editProfile(id: id, edit: ProfileEdit(
                        name: draft.name, energyKwh: draft.energyKwh, durationHours: draft.durationHours,
                        carSettings: draft.carSettings, size: draft.size, actionVerb: draft.actionVerb,
                        symbol: draft.symbol, updatesSize: draft.kind == .custom))
                    savedID = id
                } else if draft.kind == .car, let settings = draft.carSettings {
                    savedID = try await store.createCarProfile(
                        name: draft.name, settings: settings, symbol: draft.symbol).id
                } else {
                    savedID = try await store.addProfile(draft.newProfile).id
                }
                try store.selectProfile(id: savedID)
                if generation == editorGeneration { self.draft = nil }
            } catch where generation == editorGeneration {
                editorError = message(for: error)
            } catch {
                // The editor this came from is gone; report on the Jobs list instead.
                validationMessage = message(for: error)
            }
        }
    }

    func duplicate(_ profile: LoadProfile) {
        guard !isSaving else { return }
        isSaving = true
        Task {
            defer { isSaving = false }
            do {
                try await store.duplicateProfile(id: profile.id)
            } catch {
                validationMessage = message(for: error)
            }
        }
    }

    /// Surfaces the store's own reason for the failure, so a new `LoadProfileError`
    /// case explains itself; a failed request gets the server's reason or the connection line.
    func message(for error: Error) -> String {
        if let loadProfileError = error as? LoadProfileError,
           let description = loadProfileError.errorDescription {
            return description
        }
        return LoadProfileStore.message(for: error)
    }

    func profileSummary(_ profile: LoadProfile) -> String {
        guard profile.kind == .car, let car = profile.carSettings else {
            let energy = profile.energyKwh.formatted(.number.precision(.fractionLength(0 ... 1)))
            let duration = profile.durationHours.formatted(.number.precision(.fractionLength(0 ... 1)))
            return "\(energy) kWh · \(duration) hr"
        }
        guard let estimate = LoadTimingEstimator.carChargeEstimate(settings: car) else {
            return "Car estimate unavailable"
        }
        let batteryKwh = estimate.batteryKwh.formatted(.number.precision(.fractionLength(0 ... 1)))
        let durationHours = estimate.durationHours.formatted(.number.precision(.fractionLength(0 ... 1)))
        return "\(batteryKwh) kWh to add · about \(durationHours) hr"
    }

    func profileAccessibilitySummary(_ profile: LoadProfile) -> String {
        if profile.kind == .car, let car = profile.carSettings,
           let estimate = LoadTimingEstimator.carChargeEstimate(settings: car) {
            let batteryKwh = estimate.batteryKwh.formatted(.number.precision(.fractionLength(0 ... 1)))
            let durationHours = estimate.durationHours.formatted(.number.precision(.fractionLength(0 ... 1)))
            return "\(profile.name), \(batteryKwh) kilowatt-hours to add, about \(durationHours) hours at Level "
                + "\(car.chargingLevel == .level1 ? "1" : "2")"
        }
        let energyKwh = profile.energyKwh.formatted(.number.precision(.fractionLength(0 ... 1)))
        let durationHours = profile.durationHours.formatted(.number.precision(.fractionLength(0 ... 1)))
        return "\(profile.name), \(energyKwh) kilowatt-hours, \(durationHours) hours"
    }
}
