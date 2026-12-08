import PWUsageCore
import SwiftUI

/// Enter the solar system as it was installed: systems, each with its panel faces. Route-agnostic:
/// it edits a draft and hands the result to `onSave`, so a future historical entry can reuse it.
/// With a detected layout, "Review" shows the entered and detected values side by side before saving.
struct ManualLayoutEditor: View {
    let detected: DetectedSolarLayout?
    /// Whether a layout was entered before, which a Remove button then clears.
    let hasEntered: Bool
    /// Stores the layout, or clears it with nil. Returns whether it was stored.
    let onSave: (ManualSolarLayout?) async -> Bool

    @Environment(\.dismiss) private var dismiss
    @State private var draft: ManualSolarLayout
    @State private var isSaving = false
    @State private var didFailToSave = false
    @State private var isReviewing = false
    @FocusState private var focus: ManualLayoutField?

    init(
        initial: ManualSolarLayout?, detected: DetectedSolarLayout?,
        onSave: @escaping (ManualSolarLayout?) async -> Bool
    ) {
        self.detected = detected
        hasEntered = initial != nil
        self.onSave = onSave
        _draft = State(initialValue: initial ?? .starting(detected: detected))
    }

    var body: some View {
        NavigationStack {
            Form {
                ForEach($draft.systems) { $system in
                    ManualSystemSection(
                        system: $system, number: number(of: system), detected: detected,
                        canRemove: draft.systems.count > 1, focus: $focus) { remove(system) }
                }
                Section {
                    Button("Add Another System") { draft.systems.append(newSystem()) }
                        .disabled(!draft.canAddSystem)
                } footer: {
                    Text("A separate install, such as panels added later, with its own age and panels.")
                }
                if let issue = draft.normalized().serverLimitIssue {
                    Section { Text(issue).foregroundStyle(.red) }
                }
                if hasEntered { removeSection }
                if didFailToSave {
                    Section { Text("Couldn’t save your panels. Try again.").foregroundStyle(.red) }
                }
            }
            .navigationTitle("Edit Solar System")
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { primaryButton }
                // The decimal pad has no Return key.
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("Done") {
                        focus = nil
                        ManualLayoutKeyboard.dismiss()
                    }
                }
            }
            .selectsNumbersOnFocus()
            .navigationDestination(isPresented: $isReviewing) {
                ManualLayoutReview(layout: draft, detected: detected, isSaving: isSaving) { await save(draft) }
            }
            .disabled(isSaving)
        }
    }

    @ViewBuilder private var primaryButton: some View {
        if detected?.status == .detected {
            Button("Review") { isReviewing = true }.disabled(!draft.canSave)
        } else {
            Button("Save") { Task { await save(draft) } }.disabled(!draft.canSave)
        }
    }

    private var removeSection: some View {
        Section {
            Button("Remove Entered Panels", role: .destructive) { Task { await save(nil) } }
        } footer: {
            Text("Goes back to the panels found from your production.")
        }
    }

    private func number(of system: ManualSolarSystem) -> Int {
        (draft.systems.firstIndex { $0.id == system.id } ?? 0) + 1
    }

    private func remove(_ system: ManualSolarSystem) {
        draft.systems.removeAll { $0.id == system.id }
    }

    private func newSystem() -> ManualSolarSystem {
        var system = ManualSolarSystem(label: nil, installDate: nil, inverterAcKw: nil, faces: [])
        system.addFace(detected: nil)
        return system
    }

    private func save(_ layout: ManualSolarLayout?) async {
        isSaving = true
        defer { isSaving = false }
        if await onSave(layout) {
            dismiss()
        } else {
            didFailToSave = true
            isReviewing = false
        }
    }
}

/// One system: its label, install month and faces. The inverter rating is not asked for: the
/// detector measures clipping from production, which beats a typed number (and microinverters have
/// no single system-wide limit).
private struct ManualSystemSection: View {
    @Binding var system: ManualSolarSystem
    let number: Int
    let detected: DetectedSolarLayout?
    let canRemove: Bool
    let focus: FocusState<ManualLayoutField?>.Binding
    let onRemove: () -> Void

    var body: some View {
        Section {
            TextField("Name (optional)", text: $system.label.textFieldValue)
            Toggle("Installed date", isOn: hasInstallDate)
            if system.installDate != nil {
                DatePicker(
                    "Installed", selection: installDate, in: ...Date.now, displayedComponents: .date)
            }
            if canRemove { Button("Remove System", role: .destructive, action: onRemove) }
        } header: {
            Text(system.label ?? "System \(number)")
        }
        Section {
            ForEach($system.faces) { $face in
                ManualFaceFields(face: $face, detected: detected, focus: focus,
                                 number: faceNumber(face),
                                 onRemove: system.faces.count > 1 ? { removeFace(face) } : nil)
            }
        } header: {
            facesHeader
        } footer: {
            Text("A face is one roof plane. Swipe a face’s title to remove it.")
        }
    }

    /// "Faces" with a + at the right, so the faces read as one group under the system.
    private var facesHeader: some View {
        HStack {
            Text("Faces")
            Spacer()
            Button("Add Face", systemImage: "plus") { system.addFace(detected: detected) }
                .disabled(!system.canAddFace)
                .labelStyle(.iconOnly)
                .textCase(nil)
                .font(.subheadline.weight(.semibold))
        }
    }

    private func faceNumber(_ face: ManualSolarFace) -> Int {
        (system.faces.firstIndex { $0.id == face.id } ?? 0) + 1
    }

    private func removeFace(_ face: ManualSolarFace) {
        system.faces.removeAll { $0.id == face.id }
    }

    private var hasInstallDate: Binding<Bool> {
        Binding(
            get: { system.installDate != nil },
            set: { system.installDate = $0 ? (system.installDate ?? .now) : nil })
    }

    private var installDate: Binding<Date> {
        Binding(get: { system.installDate ?? .now }, set: { system.installDate = $0 })
    }
}

/// One face: panels, wattage, direction and tilt. Direction and tilt show the detected value as a
/// hint and fall back to it when left empty.
private struct ManualFaceFields: View {
    @Binding var face: ManualSolarFace
    let detected: DetectedSolarLayout?
    let focus: FocusState<ManualLayoutField?>.Binding
    let number: Int
    /// Nil for the system's only face, which cannot be removed.
    let onRemove: (() -> Void)?

    @State private var isExpanded = true
    @Environment(\.layoutDirection) private var layoutDirection

    /// The disclosure chevron opens downward: +90° in LTR, −90° in RTL, where the flipped
    /// chevron points the other way.
    private var expandedRotation: Angle {
        isExpanded ? .degrees(layoutDirection == .rightToLeft ? -90 : 90) : .degrees(0)
    }

    /// The face is a group: a title row that collapses it and swipes it away, and its fields inset
    /// beneath. The title is its own row and the fields are separate rows (not a DisclosureGroup,
    /// whose swipe action spreads to every row inside it), so only the title swipes. Each field is
    /// also its own row: several fields in one row compete for the tap and the caret lands in the
    /// wrong one, or nowhere.
    var body: some View {
        header
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                if let onRemove {
                    Button("Remove", role: .destructive, action: onRemove)
                }
            }
        if isExpanded {
            fields
        }
    }

    private var header: some View {
        Button {
            withAnimation { isExpanded.toggle() }
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "chevron.right")
                    .flipsForRightToLeftLayoutDirection(true)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .rotationEffect(expandedRotation)
                Text(face.label ?? "Face \(number)").font(.subheadline.weight(.semibold))
                Spacer()
                // Red when a value is out of range, so it shows even with the face collapsed.
                Text(face.isValid ? "\(face.panelCount) × \(Int(face.panelWatts.rounded())) W" : "Needs a fix")
                    .font(.subheadline)
                    .foregroundStyle(face.isValid ? Color.secondary : Color.red)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(isExpanded ? "Expanded" : "Collapsed")
    }

    @ViewBuilder private var fields: some View {
        TextField("Face name (optional)", text: $face.label.textFieldValue)
            .listRowInsets(Self.fieldInsets)
        numberRow("Panels", field: .panels(face.id), invalid: .panelCount) {
            TextField("Count", value: $face.panelCount, format: .number.grouping(.never))
        }
        numberRow("Panel watts", field: .watts(face.id), invalid: .panelWatts) {
            TextField("Watts", value: $face.panelWatts, format: .number.grouping(.never))
        }
        numberRow("Direction (°)", field: .azimuth(face.id), invalid: .azimuth) {
            TextField(hint(\.azimuth), value: $face.azimuthDegrees, format: .number.grouping(.never))
        }
        numberRow("Tilt (°)", field: .tilt(face.id), invalid: .tilt) {
            TextField(hint(\.tilt), value: $face.tiltDegrees, format: .number.grouping(.never))
        }
    }

    /// What an invalid value of each field should say.
    private static func message(for field: ManualSolarFace.Field) -> String {
        switch field {
        case .panelCount:
            return String(localized: "solar.system.manualEditor.validation.panelCount",
                          defaultValue: "Enter 1 to 1,000 panels.")
        case .panelWatts:
            return String(localized: "solar.system.manualEditor.validation.panelWatts",
                          defaultValue: "Panel watts are between 50 and 1,000.")
        case .azimuth:
            return String(localized: "solar.system.manualEditor.validation.azimuth",
                          defaultValue: "Direction is 0 to 360°. South is 180°.")
        case .tilt:
            return String(localized: "solar.system.manualEditor.validation.tilt",
                          defaultValue: "Tilt is 0 to 90°. Flat is 0°.")
        }
    }

    /// The fields sit inset under the title.
    private static let fieldInsets = EdgeInsets(top: 0, leading: 40, bottom: 0, trailing: 20)

    private func numberRow(
        _ title: String, field: ManualLayoutField, invalid: ManualSolarFace.Field,
        @ViewBuilder content: () -> some View
    ) -> some View {
        ManualNumberRow(
            title: title, field: field, focus: focus,
            error: face.invalidFields.contains(invalid) ? Self.message(for: invalid) : nil, content: content)
            .listRowInsets(Self.fieldInsets)
    }

    /// The detected value for a face, shown where the field is empty.
    private func hint(_ value: KeyPath<DetectedSolarLayout.Plane, Double>) -> String {
        guard let plane = detected?.planes.max(by: { $0.dcKwp < $1.dcKwp }) else {
            return String(localized: "solar.system.manualEditor.hintOptional", defaultValue: "Optional")
        }
        return String(localized: "solar.system.manualEditor.hintFound",
                      defaultValue: "Found: \(Int(plane[keyPath: value].rounded()), format: .number.grouping(.never))")
    }
}

/// Which number field has the keyboard.
enum ManualLayoutField: Hashable {
    case panels(UUID), watts(UUID), azimuth(UUID), tilt(UUID)
}

/// A title and a right-aligned number field. The whole row focuses the field, so a tap on the title
/// or the empty space places the caret, not only a tap on the text itself.
private struct ManualNumberRow<Content: View>: View {
    let title: String
    let field: ManualLayoutField
    let focus: FocusState<ManualLayoutField?>.Binding
    /// Why the value is not accepted; the value turns red and the reason shows under the row.
    var error: String?
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text(title)
                content
                    .multilineTextAlignment(.trailing)
                    .decimalKeyboard()
                    .foregroundStyle(error == nil ? Color.primary : Color.red)
                    .focused(focus, equals: field)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
            if let error {
                Text(error).font(.caption).foregroundStyle(.red)
            }
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .onTapGesture { focus.wrappedValue = field }
    }
}

extension Optional where Wrapped == String {
    /// A text field's binding for an optional string.
    var textFieldValue: String {
        get { self ?? "" }
        set { self = newValue.isEmpty ? nil : newValue }
    }
}

extension View {
    @ViewBuilder func decimalKeyboard() -> some View {
        #if os(iOS)
            keyboardType(.decimalPad)
        #else
            self
        #endif
    }
}
