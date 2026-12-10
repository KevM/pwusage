import PWUsageCore
import SwiftUI

/// What Settings needs to open the Connections screen: where to read and save, and what to do once
/// the server signed every session out.
struct ConnectionsSettingsAccess {
    let api: any MobileConnectionsAPI
    let onSignedOutEverywhere: () -> Void
}

/// Settings > Connections: AI apps and billing integration tokens that can read the home's data, and
/// sign out everywhere. Matches the web Connections page.
struct ConnectionsSettingsView: View {
    /// Owned here so a redraw of Settings keeps the list and a just-created token.
    @State private var model: ConnectionsSettingsModel
    private let onSignedOutEverywhere: () -> Void

    init(siteID: String, access: ConnectionsSettingsAccess) {
        _model = State(initialValue: ConnectionsSettingsModel(siteID: siteID, api: access.api))
        onSignedOutEverywhere = access.onSignedOutEverywhere
    }

    @State private var isConfirmingSignOutEverywhere = false
    /// What was copied last, so its button can say so.
    @State private var copied: CopiedValue?

    /// A token is named by its id, so a newer token never shows the last one's "Copied".
    private enum CopiedValue: Equatable {
        case mcpAddress
        case token(id: String)
    }

    var body: some View {
        List {
            if let message = model.errorMessage {
                Section {
                    Text(message).foregroundStyle(.red)
                }
            }
            aiAssistantsSection
            tokensSection
            faqSection
            signOutEverywhereSection
        }
        .navigationTitle(ConnectionsPresentation.title)
        .inlineNavigationTitle()
        .task { await model.load() }
        .refreshable { await model.load() }
    }

    private var aiAssistantsSection: some View {
        Section {
            let address = ConnectionsPresentation.mcpServerURL(origin: model.origin).absoluteString
            VStack(alignment: .leading, spacing: 6) {
                Text("Add this address to Claude, ChatGPT or another AI app to ask questions about this home.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Text(address)
                    .font(.callout.monospaced())
                    .textSelection(.enabled)
            }
            Button(copied == .mcpAddress ? "Copied" : "Copy Address") { copy(address, as: .mcpAddress) }
                .accessibilityLabel("Copy MCP server address")
            Link("Setup Steps", destination: ConnectionsPresentation.setupStepsURL(origin: model.origin))
            connectionRows(model.apps)
        } header: {
            Text("AI Assistants")
        } footer: {
            if case .loading = model.connections { Text("Loading connections…") }
            if case .failed = model.connections { Text("Couldn’t load connections.") }
        }
    }

    private var tokensSection: some View {
        Section("Billing Integration Tokens") {
            connectionRows(model.tokens)
            TextField("Integration name", text: $model.tokenName, prompt: Text("Home Assistant"))
                .textInputAutocapitalization(.words)
                .submitLabel(.done)
                .onSubmit { Task { await model.createToken() } }
                .onChange(of: model.tokenName) { _, name in
                    if name.count > 80 { model.tokenName = String(name.prefix(80)) }
                }
                .accessibilityLabel("Integration name")
            ProminentActionButton(title: "Create Token", busyTitle: "Creating…", isBusy: model.isCreating,
                                  isEnabled: model.canCreateToken) {
                Task { await model.createToken() }
            }
            if let token = model.createdToken {
                createdTokenRows(token)
            }
        }
    }

    @ViewBuilder
    private func createdTokenRows(_ token: ConnectionsSettingsModel.CreatedToken) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Copy this token now. It’s shown once.").font(.footnote.weight(.semibold))
            Text(token.value)
                .font(.callout.monospaced())
                .textSelection(.enabled)
        }
        Button(copied == .token(id: token.id) ? "Copied" : "Copy Token") { copy(token.value, as: .token(id: token.id)) }
    }

    private var faqSection: some View {
        Section {
            DisclosureGroup("Connection FAQ") {
                VStack(alignment: .leading, spacing: 8) {
                    Text("How do I use an integration token?").font(.subheadline.weight(.semibold))
                    Text("An integration token gives a script read-only access to this home’s current bill "
                        + "and rate period banks.")
                    Text("Send a GET request to \(ConnectionsPresentation.billingEndpointPath) with "
                        + "Authorization: Bearer <token>.")
                    Text("Send the returned ETag as If-None-Match on later requests. A 304 response means you "
                        + "can reuse the previous bill.")
                    Text(ConnectionsPresentation.curlExample(origin: model.origin))
                        .font(.caption.monospaced())
                        .textSelection(.enabled)
                }
                .font(.footnote)
            }
        }
    }

    private var signOutEverywhereSection: some View {
        Section {
            Button("Sign Out Everywhere", role: .destructive) { isConfirmingSignOutEverywhere = true }
                .disabled(model.isSigningOutEverywhere)
                .confirmationDialog("Sign out everywhere?", isPresented: $isConfirmingSignOutEverywhere,
                                    titleVisibility: .visible) {
                    Button("Sign Out Everywhere", role: .destructive) {
                        Task { if await model.signOutEverywhere() { onSignedOutEverywhere() } }
                    }
                    Button("Cancel", role: .cancel) {}
                } message: {
                    Text("This signs you out of PWUsage on every device, including this one, disconnects every "
                        + "connected app and revokes every integration token. You’ll sign in again, then "
                        + "reconnect the apps and create new tokens for the scripts you still use.")
                }
        } footer: {
            Text("Signs you out on every device, disconnects every connected app and revokes every "
                + "integration token.")
        }
    }

    @ViewBuilder
    private func connectionRows(_ connections: [MobileConnection]) -> some View {
        ForEach(connections) { connection in
            ConnectionRow(connection: connection, isRevoking: model.revokingID == connection.id) {
                Task { await model.revoke(connection) }
            }
        }
    }

    private func copy(_ text: String, as value: CopiedValue) {
        Clipboard.copy(text)
        copied = value
    }
}

private struct ConnectionRow: View {
    let connection: MobileConnection
    let isRevoking: Bool
    let onRevoke: () -> Void

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(connection.clientName).font(.body.weight(.medium))
                Text(ConnectionsPresentation.source(for: connection))
                    .font(.caption).foregroundStyle(.secondary)
                Text(ConnectionsPresentation.detail(for: connection))
                    .font(.caption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 4)
            let action = ConnectionsPresentation.actionTitle(for: connection)
            let actionAccessibility = String(localized: "connections.row.accessibility",
                                             defaultValue: "\(action) \(connection.clientName)")
            Button(action, role: .destructive, action: onRevoke)
                .buttonStyle(.bordered)
                .disabled(isRevoking)
                .accessibilityLabel(actionAccessibility)
        }
    }
}
