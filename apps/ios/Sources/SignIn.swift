import SwiftUI

/// The frame both sign-in steps share: the logo, one field and one button.
private struct EntryForm<Field: View, Footer: View>: View {
    let title: String
    let button: String
    let canSubmit: Bool
    let submit: () async throws -> Void
    @ViewBuilder let field: Field
    @ViewBuilder let footer: Footer
    @State private var problem = ""
    @State private var isBusy = false

    var body: some View {
        VStack(spacing: 20) {
            Image("Logo").resizable().frame(width: 84, height: 84).clipShape(.rect(cornerRadius: 20))
            Text(title).font(.title2.bold())
            field
                .padding(.horizontal, 18).padding(.vertical, 14)
                .background(Color(.secondarySystemBackground), in: .capsule)
                .onSubmit(send)
            Button(action: send) {
                Text(button).fontWeight(.semibold).frame(maxWidth: .infinity).padding(.vertical, 6)
            }
            .buttonStyle(.glassProminent)
            .disabled(!canSubmit || isBusy)
            if !problem.isEmpty { Text(problem).font(.footnote).foregroundStyle(.red).multilineTextAlignment(.center) }
            footer.font(.footnote)
        }
        .frame(maxWidth: 360)
        .padding(.horizontal, 24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func send() {
        guard canSubmit, !isBusy else { return }
        isBusy = true
        problem = ""
        Task {
            do { try await submit() } catch { problem = error.localizedDescription }
            isBusy = false
        }
    }
}

struct ServerForm: View {
    @Environment(Server.self) private var server
    @State private var address = ""

    var body: some View {
        EntryForm(title: "Connect to Blob-1", button: "Connect", canSubmit: !address.isEmpty) {
            try await server.use(address)
        } field: {
            TextField("blob.example.com", text: $address)
                .keyboardType(.URL).textContentType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
        } footer: {
            EmptyView()
        }
        .onAppear { address = server.address }
    }
}

struct PasswordForm: View {
    @Environment(Server.self) private var server
    @State private var password = ""

    var body: some View {
        EntryForm(title: server.host, button: "Sign In", canSubmit: !password.isEmpty) {
            try await server.signIn(password)
        } field: {
            SecureField("Password", text: $password).textContentType(.password)
        } footer: {
            Button("Change server") { server.changeServer() }
        }
    }
}

/// First-time setup and unlocking happen in the web app.
struct LockedNotice: View {
    @Environment(Server.self) private var server

    var body: some View {
        ContentUnavailableView {
            Label("Locked", systemImage: "lock")
        } description: {
            Text("Unlock \(server.host) in the web app first.")
        } actions: {
            if let url = URL(string: server.address) { Link("Open Web App", destination: url).buttonStyle(.glassProminent) }
            Button("Try Again") { Task { await server.check() } }
            Button("Change Server") { server.changeServer() }
        }
    }
}

/// The app and the server cannot work together until one is updated.
struct OutdatedNotice: View {
    @Environment(Server.self) private var server

    var body: some View {
        ContentUnavailableView {
            Label("Update to Go On", systemImage: "arrow.up.circle")
        } description: {
            Text("This app and \(server.host) are on versions that don't work together.")
        } actions: {
            Button("Try Again") { Task { await server.check() } }.buttonStyle(.glassProminent)
            Button("Change Server") { server.changeServer() }
        }
    }
}
