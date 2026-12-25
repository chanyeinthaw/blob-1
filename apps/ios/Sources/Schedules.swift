import SwiftUI

struct SchedulesTab: View {
    @Environment(Server.self) private var server
    @State private var state: ScheduleState?
    @State private var isAdding = false
    @State private var problem = ""

    var body: some View {
        NavigationStack {
            List {
                if let state {
                    if !state.schedules.isEmpty {
                        Section("Scheduled") {
                            ForEach(state.schedules.sorted { $0.nextDue < $1.nextDue }) { item in
                                row(item.kind == "cron" ? "repeat" : "clock", item.text, due(item.nextDue, state.timezone) + (item.kind == "cron" ? " · repeats" : ""))
                                    .swipeActions { remove("schedules.remove", item.id) }
                            }
                        }
                    }
                    if !state.watches.isEmpty {
                        Section("Watching For") {
                            ForEach(state.watches) { watch in
                                row("eye", watch.text, watch.until.map { "Until \(due($0, state.timezone))" } ?? "No end")
                                    .swipeActions { remove("watches.remove", watch.id) }
                            }
                        }
                    }
                    if let checkin = state.checkin {
                        Section("Check-ins") {
                            row("heart", every(checkin.every), "\(days(checkin.days)), \(Int(checkin.startHour)):00 to \(Int(checkin.endHour)):00")
                        }
                    }
                }
            }
            .overlay {
                if let state {
                    if state.schedules.isEmpty, state.watches.isEmpty, state.checkin == nil { ContentUnavailableView("Nothing Scheduled", systemImage: "calendar") }
                } else {
                    Waiting(problem: problem)
                }
            }
            .navigationTitle("Schedules")
            .navigationSubtitle(server.isOffline ? "Offline" : "")
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Add", systemImage: "plus") { isAdding = true } } }
            .sheet(isPresented: $isAdding) { NewScheduleSheet(timezone: state?.timezone, added: refresh) }
            .refreshable { await refresh() }
            .task(id: server.revision) { await refresh() }
        }
    }

    private func refresh() async {
        if state == nil { state = server.kept("schedules") }
        do { state = try await server.call("schedules.get", as: ScheduleState.self, keep: "schedules") } catch { problem = error.localizedDescription }
    }

    private func remove(_ method: String, _ id: String) -> some View {
        Button("Delete", systemImage: "trash", role: .destructive) {
            Task {
                try? await server.run(method, NameRequest(id: id))
                await refresh()
            }
        }
    }

    private func row(_ icon: String, _ text: String, _ note: String) -> some View {
        Label {
            VStack(alignment: .leading, spacing: 3) {
                Text(text).lineLimit(3)
                Text(note).font(.footnote).foregroundStyle(.secondary)
            }
        } icon: { Image(systemName: icon) }
    }

    private func due(_ at: Double, _ zone: String) -> String {
        var style = Date.FormatStyle.dateTime.weekday().day().month().hour().minute()
        style.timeZone = TimeZone(identifier: zone) ?? .current
        return Date(timeIntervalSince1970: at).formatted(style)
    }

    private func every(_ seconds: Double) -> String {
        let n = Int(seconds) / 60
        return n % 60 == 0 ? (n == 60 ? "Every hour" : "Every \(n / 60) hours") : "Every \(n) minutes"
    }

    private func days(_ names: [String]) -> String {
        names.count == 7 || names == ["daily"] ? "Every day" : names == ["mon", "tue", "wed", "thu", "fri"] ? "Mon to Fri" : names.map(\.capitalized).joined(separator: ", ")
    }
}

private struct NewScheduleSheet: View {
    enum Repeat: String, CaseIterable { case never = "Never", daily = "Every Day", weekdays = "Weekdays", weekly = "Every Week", monthly = "Every Month" }

    let timezone: String?
    let added: () async -> Void
    @Environment(Server.self) private var server
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var date = Date.now.addingTimeInterval(3600)
    @State private var repeats = Repeat.never
    @State private var problem = ""

    private var zone: TimeZone { timezone.flatMap(TimeZone.init(identifier:)) ?? .current }

    var body: some View {
        NavigationStack {
            Form {
                TextField("What should Blob-1 do?", text: $text, axis: .vertical).lineLimit(2...6)
                DatePicker("When", selection: $date).environment(\.timeZone, zone)
                Picker("Repeat", selection: $repeats) { ForEach(Repeat.allCases, id: \.self) { Text($0.rawValue) } }
                if !problem.isEmpty { Text(problem).foregroundStyle(.red) }
            }
            .navigationTitle("New Schedule")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", systemImage: "xmark") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add", systemImage: "checkmark") { Task { await add() } }.disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func add() async {
        do {
            try await server.run("schedules.add", NewSchedule(text: text.trimmingCharacters(in: .whitespacesAndNewlines), kind: repeats == .never ? "at" : "cron", when: when))
            dismiss()
            await added()
        } catch { problem = error.localizedDescription }
    }

    /// A local time in the server's timezone, or a cron line when it repeats.
    private var when: String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let c = calendar.dateComponents([.year, .month, .day, .hour, .minute, .weekday], from: date)
        let (hour, minute, day) = (c.hour!, c.minute!, c.day!)
        return switch repeats {
        case .never: String(format: "%04d-%02d-%02dT%02d:%02d", c.year!, c.month!, day, hour, minute)
        case .daily: "\(minute) \(hour) * * *"
        case .weekdays: "\(minute) \(hour) * * 1-5"
        case .weekly: "\(minute) \(hour) * * \(c.weekday! - 1)"
        case .monthly: "\(minute) \(hour) \(day) * *"
        }
    }
}
