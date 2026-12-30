import SwiftUI

/// The page before the app itself: Blob-1's face, what this step is, and below that what to do.
private struct EntryPage<Controls: View>: View {
    let title: String
    var note = ""
    /// Whether the note is a server that answered.
    var isReached = false
    var isAwake = true
    var isBusy = false
    var looksDown = false
    var back: (() -> Void)?
    @ViewBuilder let controls: Controls

    var body: some View {
        VStack(spacing: 0) {
            BlobFace(isAwake: isAwake || isBusy, isLively: isBusy || !isAwake && !looksDown, looksDown: looksDown).frame(width: 118, height: 118)
            Text(title).font(.title.weight(.semibold)).padding(.top, 20)
            if !note.isEmpty {
                HStack(spacing: 7) {
                    if isReached { Circle().fill(.green).frame(width: 8, height: 8) }
                    Text(note)
                }
                .foregroundStyle(Color.secondary).multilineTextAlignment(.center).padding(.top, 6)
            }
        }
        .padding(.horizontal, 24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .safeAreaInset(edge: .bottom, spacing: 0) { controls.frame(maxWidth: 480).padding(.horizontal, 16).padding(.bottom, 10) }
        .background(Color.page.ignoresSafeArea())
        .overlay(alignment: .topLeading) {
            if let back {
                Button("Change Server", systemImage: "chevron.left", action: back)
                    .labelStyle(.iconOnly).font(.title3.weight(.medium)).buttonStyle(.plain)
                    .frame(width: 44, height: 44).contentShape(.circle)
                    .glassEffect(.regular.interactive(), in: .circle)
                    .padding(.leading, 16).padding(.top, 8)
            }
        }
    }
}

/// A sign-in step: one field over the keyboard, with the button that sends it.
private struct EntryForm<Input: View>: View {
    let title: String
    var note = ""
    var isAwake = true
    let button: String
    let canSubmit: Bool
    /// Changes as the field does, which takes back what was wrong.
    let typed: String
    var back: (() -> Void)?
    let submit: () async throws -> Void
    @ViewBuilder let input: Input
    @FocusState private var isFocused: Bool
    @State private var problem = ""
    @State private var isBusy = false

    var body: some View {
        EntryPage(title: title, note: note, isReached: !note.isEmpty, isAwake: isAwake, isBusy: isBusy, looksDown: !problem.isEmpty, back: back) {
            VStack(spacing: 12) {
                if !problem.isEmpty { Text(problem).font(.footnote).foregroundStyle(.red).multilineTextAlignment(.center).transition(.opacity) }
                HStack(spacing: 10) {
                    input.focused($isFocused).submitLabel(.go).onSubmit(send)
                    Button(button, systemImage: "arrow.right", action: send)
                        .labelStyle(.iconOnly).font(.headline).foregroundStyle(.white).frame(width: 40, height: 40)
                        .opacity(isBusy ? 0 : 1).overlay { if isBusy { ProgressView().tint(.white) } }
                        .background(canSubmit ? AnyShapeStyle(.brand) : AnyShapeStyle(.quaternary), in: .circle)
                        .disabled(!canSubmit || isBusy)
                }
                .padding(.leading, 20).padding(.trailing, 6).frame(height: 52)
                .contentShape(.capsule)
                .onTapGesture { isFocused = true }
                .background { Color.clear.glassEffect(.regular, in: .capsule) }
                .overlay { Capsule().strokeBorder(.red.opacity(problem.isEmpty ? 0 : 0.45)) }
            }
        }
        .animation(.snappy(duration: 0.25), value: problem)
        .sensoryFeedback(.error, trigger: problem) { _, now in !now.isEmpty }
        .onAppear { isFocused = true }
        .onChange(of: typed) { if !typed.isEmpty { problem = "" } }
    }

    private func send() {
        guard canSubmit, !isBusy else { return }
        isBusy = true
        problem = ""
        Task {
            do { try await submit() } catch { problem = error.localizedDescription }
            isBusy = false
            isFocused = true
        }
    }
}

struct ServerForm: View {
    @Environment(Server.self) private var server
    @State private var address = ""

    var body: some View {
        EntryForm(title: "Connect to Blob-1", button: "Connect", canSubmit: !address.trimmed.isEmpty, typed: address) {
            try await server.use(address)
        } input: {
            TextField("blob.example.com", text: $address)
                .keyboardType(.URL).textContentType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
        }
        .onAppear { address = server.address }
    }
}

struct PasswordForm: View {
    @Environment(Server.self) private var server
    @State private var password = ""

    var body: some View {
        EntryForm(title: "Sign In", note: server.host, isAwake: false, button: "Sign In", canSubmit: !password.isEmpty, typed: password, back: { server.changeServer() }) {
            do { try await server.signIn(password) } catch {
                password = ""
                throw error
            }
        } input: {
            SecureField("Password", text: $password).textContentType(.password)
        }
    }
}

/// The main button at the end of a page that has no field.
private struct EntryButton: View {
    let label: String
    let action: () -> Void

    var body: some View {
        Button(action: action) { Text(label).fontWeight(.semibold).frame(maxWidth: .infinity).frame(height: 40) }.buttonStyle(.glassProminent)
    }
}

/// First-time setup and unlocking happen in the web app.
struct LockedNotice: View {
    @Environment(Server.self) private var server
    @Environment(\.openURL) private var open

    var body: some View {
        EntryPage(title: "Locked", note: server.host, isAwake: false, back: { server.changeServer() }) {
            VStack(spacing: 6) {
                if let url = URL(string: server.address) { EntryButton(label: "Unlock in the Web App") { open(url) } }
                Button("Try Again") { Task { await server.check() } }.buttonStyle(.plain).fontWeight(.medium).frame(height: 44)
            }
        }
    }
}

/// The app and the server cannot work together until the older one is updated.
struct OutdatedNotice: View {
    @Environment(Server.self) private var server
    @State private var canUpdate: Bool?
    @State private var isUpdating = false
    @State private var problem = ""

    var body: some View {
        EntryPage(title: "Update to Go On", note: problem.isEmpty ? why : problem, isBusy: isUpdating, looksDown: !problem.isEmpty, back: { server.changeServer() }) {
            if isUpdating {
                ProgressView().frame(height: 52)
            } else if !server.isOlderThanServer, canUpdate == true {
                EntryButton(label: "Update Server") { update() }
            } else {
                EntryButton(label: "Try Again") { Task { await server.check() } }
            }
        }
        // A server too old to say cannot be updated from here.
        .task { if !server.isOlderThanServer { canUpdate = (try? await server.canUpdate()) ?? false } }
    }

    private var why: String {
        if server.isOlderThanServer { return "This app is older than \(server.host). Install the newest one." }
        return "\(server.host) is older than this app.\(canUpdate == false ? " Update it there." : "")"
    }

    private func update() {
        (isUpdating, problem) = (true, "")
        Task {
            do { try await server.update() } catch { problem = error.localizedDescription }
            isUpdating = false
        }
    }
}
