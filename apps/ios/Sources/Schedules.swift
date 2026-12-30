import SwiftUI

struct SchedulesPlace: View {
    /// What the sheet is for.
    private enum Editing: Identifiable {
        case schedule(ScheduleItem?), watch(WatchItem?)

        var id: String {
            switch self {
            case .schedule(let item): item?.id ?? "new"
            case .watch(let item): item?.id ?? "new watch"
            }
        }
    }

    @Environment(Server.self) private var server
    @State private var data = Loaded<ScheduleState>("schedules.get", keep: "schedules")
    @State private var editing: Editing?
    @State private var showsCheckins = false

    var body: some View {
        SettingsForm(title: "Schedules", data: data) { state in
            Section("Watching for") {
                ForEach(state.watches) { watch in
                    Button { editing = .watch(watch) } label: { row(watch.text, watch.until.map { "Until \(due($0, state.timezone))" }) }
                        .foregroundStyle(Color.primary)
                        .swipeActions { remove("watches.remove", watch.id) }
                }
                Button("Add Watch", systemImage: "plus") { editing = .watch(nil) }
            }
            Section("Scheduled") {
                ForEach(state.schedules.sorted { $0.nextDue < $1.nextDue }) { item in
                    Button { editing = .schedule(item) } label: {
                        row(item.text, item.kind == "cron" ? "\(Rhythm(item.when)?.summary ?? item.when) · next \(due(item.nextDue, state.timezone))" : due(item.nextDue, state.timezone))
                    }
                    .foregroundStyle(Color.primary)
                    // One that answers somewhere else would lose that when added again.
                    .disabled(item.target != nil)
                    .swipeActions { remove("schedules.remove", item.id) }
                }
                Button("Add Schedule", systemImage: "plus") { editing = .schedule(nil) }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .navigationSubtitle(server.isOffline ? "Offline" : "")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Check-ins", systemImage: "clock.badge.checkmark") { showsCheckins = true }.tint(Color.primary).disabled(data.value == nil)
            }
        }
        .sheet(isPresented: $showsCheckins) { checkins }
        .sheet(item: $editing) { what in
            let zone = data.value.flatMap { TimeZone(identifier: $0.timezone) } ?? .current
            switch what {
            case .schedule(let item): ScheduleSheet(item: item, zone: zone) { await data.refresh(server) }
            case .watch(let item): WatchSheet(item: item, zone: zone) { await data.refresh(server) }
            }
        }
    }

    private var checkins: some View {
        NavigationStack {
            Form {
                Group {
                    if let state = data.value {
                        CheckinSection(checkin: state.checkin, next: state.nextCheckin.map { due($0, state.timezone) }) { checkin in
                            if let checkin { await data.run(server) { try await server.run("checkin.set", checkin) } } else { await data.run(server, "checkin.clear") }
                        }
                    }
                    if !data.problem.isEmpty { Text(data.problem).foregroundStyle(.red) }
                }
                .cardRows()
            }
            .onPage()
            .disabled(data.isBusy)
            .navigationTitle("Check-ins")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { showsCheckins = false } } }
        }
        .presentationDetents(data.value?.checkin == nil ? [.medium] : [.large])
        .onDisappear { data.problem = "" }
    }

    private func remove(_ method: String, _ id: String) -> some View {
        Button("Delete", systemImage: "trash", role: .destructive) { Task { await data.run(server, method, ["id": .text(id)]) } }
    }

    private func row(_ text: String, _ note: String?) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(text).lineLimit(3)
            if let note { Text(note).font(.footnote).foregroundStyle(Color.secondary) }
        }
    }

    private func due(_ at: Double, _ zone: String) -> String {
        var style = Date.FormatStyle.dateTime.weekday().day().month().hour().minute()
        style.timeZone = TimeZone(identifier: zone) ?? .current
        return Date(timeIntervalSince1970: at).formatted(style)
    }
}

/// When Blob-1 looks around by itself. Each change is saved at once.
private struct CheckinSection: View {
    let checkin: Checkin?
    let next: String?
    let save: (Checkin?) async -> Void

    private static let days = [("mon", "M", "Monday"), ("tue", "T", "Tuesday"), ("wed", "W", "Wednesday"), ("thu", "T", "Thursday"), ("fri", "F", "Friday"), ("sat", "S", "Saturday"), ("sun", "S", "Sunday")]
    /// The same choices as on the web and the Mac. Others are typed in, in minutes.
    private static let rates = [(900, "15m"), (1800, "30m"), (3600, "1h"), (7200, "2h"), (14400, "4h")]
    @State private var minutes = ""

    var body: some View {
        Section {
            Toggle(isOn: .init { checkin != nil } set: { on in Task { await save(on ? Checkin() : nil) } }) {
                Text("Check in regularly")
                if let next { Text("Next \(next)") }
            }
            if let checkin {
                VStack(spacing: 12) {
                    LabeledContent("Every", value: Self.length(checkin.every))
                    Picker("Every", selection: change(checkin, \.every)) { ForEach(Self.rates, id: \.0) { Text($0.1).tag($0.0) } }.pickerStyle(.segmented)
                }
                HStack {
                    TextField("Custom minutes", text: $minutes).keyboardType(.numberPad)
                    if !minutes.isEmpty {
                        Button("Set") {
                            var next = checkin
                            next.every = (Int(minutes) ?? 0) * 60
                            minutes = ""
                            Task { await save(next) }
                        }
                        .disabled(!(5...10080 ~= Int(minutes) ?? 0))
                    }
                }
                HStack(spacing: 0) {
                    ForEach(Self.days, id: \.0) { id, letter, name in
                        let isOn = checkin.days.contains(id)
                        Button {
                            var next = checkin
                            next.days = Self.days.map(\.0).filter { ($0 == id) != checkin.days.contains($0) }
                            Task { await save(next) }
                        } label: {
                            Text(letter).font(.subheadline.weight(.semibold)).frame(width: 36, height: 36)
                                .foregroundStyle(isOn ? Color.white : .secondary)
                                .background(isOn ? Color.brand : Color(.secondarySystemFill), in: .circle)
                        }
                        .buttonStyle(.plain)
                        // At least one day stays on.
                        .disabled(isOn && checkin.days.count == 1)
                        .accessibilityLabel(name)
                        .accessibilityAddTraits(isOn ? .isSelected : [])
                        .frame(maxWidth: .infinity)
                    }
                }
                Picker("From", selection: hours(checkin, start: true)) { ForEach(0..<24, id: \.self) { Text(Self.hour($0)) } }
                Picker("To", selection: hours(checkin, start: false)) { ForEach(1..<25, id: \.self) { Text(Self.hour($0)) } }
            }
        }
    }

    private func change<Value>(_ checkin: Checkin, _ field: WritableKeyPath<Checkin, Value>) -> Binding<Value> {
        .init { checkin[keyPath: field] } set: { value in
            var next = checkin
            next[keyPath: field] = value
            Task { await save(next) }
        }
    }

    /// The end stays after the start: moving one past the other takes it along.
    private func hours(_ checkin: Checkin, start: Bool) -> Binding<Int> {
        .init { start ? checkin.startHour : checkin.endHour } set: { hour in
            var next = checkin
            next.startHour = start ? hour : min(checkin.startHour, hour - 1)
            next.endHour = start ? max(checkin.endHour, hour + 1) : hour
            Task { await save(next) }
        }
    }

    private static func hour(_ n: Int) -> String { String(format: "%02d:00", n) }

    private static func length(_ seconds: Int) -> String {
        seconds % 86400 == 0 ? "\(seconds / 86400)d" : seconds % 3600 == 0 ? "\(seconds / 3600)h" : "\(seconds / 60)m"
    }
}

/// How a schedule repeats, for the cron lines the picker can make.
private struct Rhythm {
    enum Kind: String, CaseIterable { case never = "Never", daily = "Every Day", weekdays = "Weekdays", weekly = "Every Week", monthly = "Every Month", custom = "Custom" }

    let kind: Kind
    let hour: Int
    let minute: Int
    /// The weekday from 0, or the day of the month.
    var day = 0

    init?(_ cron: String) {
        let parts = cron.split(separator: " ").map(String.init)
        guard parts.count == 5, let minute = Int(parts[0]), let hour = Int(parts[1]), parts[3] == "*" else { return nil }
        (self.minute, self.hour) = (minute, hour)
        switch (parts[2], parts[4]) {
        case ("*", "*"): kind = .daily
        case ("*", "1-5"): kind = .weekdays
        case ("*", let day):
            guard let n = Int(day), 0...6 ~= n else { return nil }
            (kind, self.day) = (.weekly, n)
        case (let day, "*"):
            guard let n = Int(day) else { return nil }
            (kind, self.day) = (.monthly, n)
        default: return nil
        }
    }

    var summary: String {
        let time = String(format: "%02d:%02d", hour, minute)
        return switch kind {
        case .weekly: "Every \(Calendar(identifier: .gregorian).weekdaySymbols[day]) \(time)"
        case .monthly: "Day \(day) of each month \(time)"
        default: "\(kind.rawValue) \(time)"
        }
    }
}

/// `date` as the server reads a time: local to its timezone.
private func localTime(_ date: Date, _ zone: TimeZone) -> String {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    let c = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: date)
    return String(format: "%04d-%02d-%02dT%02d:%02d", c.year!, c.month!, c.day!, c.hour!, c.minute!)
}

private struct ScheduleSheet: View {
    let item: ScheduleItem?
    let zone: TimeZone
    let saved: () async -> Void
    @Environment(Server.self) private var server
    @State private var text: String
    @State private var date: Date
    @State private var repeats: Rhythm.Kind
    @State private var cron: String

    init(item: ScheduleItem?, zone: TimeZone, saved: @escaping () async -> Void) {
        self.item = item
        self.zone = item.flatMap { TimeZone(identifier: $0.timezone) } ?? zone
        self.saved = saved
        _text = State(initialValue: item?.text ?? "")
        _date = State(initialValue: item.map { Date(timeIntervalSince1970: $0.nextDue) } ?? .now.addingTimeInterval(3600))
        _repeats = State(initialValue: item?.kind == "cron" ? Rhythm(item!.when)?.kind ?? .custom : .never)
        _cron = State(initialValue: item?.kind == "cron" ? item!.when : "0 9 * * *")
    }

    var body: some View {
        AddSheet(title: item == nil ? "New Schedule" : "Schedule", button: "Save", canAdd: !text.trimmed.isEmpty && (repeats != .custom || !cron.trimmed.isEmpty)) {
            try await server.run("schedules.add", JSON.object([
                "text": .text(text.trimmed), "kind": .text(repeats == .never ? "at" : "cron"), "when": .text(when), "timezone": .text(zone.identifier == "GMT" ? "UTC" : zone.identifier),
            ]))
            // The server has no call to change one, so the new one takes the old one's place.
            if let item { try await server.run("schedules.remove", NameRequest(id: item.id)) }
            await saved()
        } content: {
            TextField("What should Blob-1 do?", text: $text, axis: .vertical).lineLimit(2...20)
            Section {
                Picker("Repeat", selection: $repeats) { ForEach(Rhythm.Kind.allCases, id: \.self) { Text($0.rawValue) } }
                if repeats == .custom {
                    PlainField("Cron", text: $cron).font(.body.monospaced())
                } else {
                    DatePicker(repeats == .never ? "When" : repeats == .daily || repeats == .weekdays ? "At" : "On", selection: $date, displayedComponents: repeats == .daily || repeats == .weekdays ? .hourAndMinute : [.date, .hourAndMinute])
                        .environment(\.timeZone, zone)
                }
            }
        }
    }

    private var when: String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let c = calendar.dateComponents([.day, .hour, .minute, .weekday], from: date)
        let time = "\(c.minute!) \(c.hour!)"
        return switch repeats {
        case .never: localTime(date, zone)
        case .daily: "\(time) * * *"
        case .weekdays: "\(time) * * 1-5"
        case .weekly: "\(time) * * \(c.weekday! - 1)"
        case .monthly: "\(time) \(c.day!) * *"
        case .custom: cron.trimmed
        }
    }
}

/// Something to look out for at each check-in.
private struct WatchSheet: View {
    let item: WatchItem?
    let zone: TimeZone
    let saved: () async -> Void
    @Environment(Server.self) private var server
    @State private var text: String
    @State private var ends: Bool
    @State private var until: Date

    init(item: WatchItem?, zone: TimeZone, saved: @escaping () async -> Void) {
        self.item = item
        self.zone = zone
        self.saved = saved
        _text = State(initialValue: item?.text ?? "")
        _ends = State(initialValue: item?.until != nil)
        _until = State(initialValue: item?.until.map(Date.init(timeIntervalSince1970:)) ?? .now.addingTimeInterval(7 * 86400))
    }

    var body: some View {
        // One that answers somewhere else would lose that when added again, so it can only be read.
        AddSheet(title: item == nil ? "New Watch" : "Watch", button: "Save", canAdd: !text.trimmed.isEmpty && item?.target == nil) {
            try await server.run("watches.add", JSON.object(["text": .text(text.trimmed), "until": ends ? .text(localTime(until, zone)) : nil]))
            if let item { try await server.run("watches.remove", NameRequest(id: item.id)) }
            await saved()
        } content: {
            TextField("Tell me when…", text: $text, axis: .vertical).lineLimit(2...20)
            Section {
                Toggle("Stop at a date", isOn: $ends)
                if ends { DatePicker("Until", selection: $until).environment(\.timeZone, zone) }
            }
        }
    }
}
