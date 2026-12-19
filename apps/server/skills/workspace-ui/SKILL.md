---
name: workspace-ui
description: Send interactive OpenUI cards, tables, charts, and forms bound to App KV or extension functions.
---

# OpenUI cards

Use plain text for short answers and OpenUI for structured briefings, charts, tables or forms. Keep credentials out of chat, generated UI and App KV.

Use `send` with a web message's `reply` token or `to` (`d…`) for chat, or `notify` (with a `title`) for Inbox notifications. Include `text`, `ui`, or both. OpenUI renders inline in Chat or Inbox, and the owner can expand wide views into a modal. For example:

```json
{"reply":"m42","text":"Sales fell 4% this week.","ui":{"component":"OpenUI","title":"Sales","content":"root = Stack([Metric(\"Weekly sales\", \"$960\")])"}}
```

Set `component: "OpenUI"`, a concise `title`, and `content` containing plain OpenUI Lang. Use one statement per line, starting with `root = Stack([...])`. Use only the components and data operations below. No scripts or external resources.

## Layout and display

- `Stack([children])` lays out a column.
- `Flex([children], "row", 12, true, "center", "space-between")` takes children, direction, pixel gap, wrap, align-items and justify-content. Only children are required. Direction is row or column, optionally suffixed with -reverse. Align accepts start, center, end, stretch or baseline. Justify accepts start, center, end, space-between, space-around or space-evenly. Flex containers can nest.
- `Text("plain text")`, `Metric("label", "formatted value")`, `Bars(["label"], [3])` with nonnegative numbers, `Table(["heading"], [["cell"]])`.
- `Reply("suggested answer")` fills the composer for owner review.

## Forms and state

Declare local state with `$name = ""`, `$count = 1` or `$active = false`. Pass the variable directly to bind a field. Fields take a label, a binding and an optional required flag. Select and Combobox also take options before the binding.

- `Input("Name", $name, true)`, `NumberInput("Count", $count)`, `Checkbox("Active", $active)`.
- `Select("Unit", ["pages","hours"], $unit)` and searchable `Combobox("Project", [{label:"Work",value:"work"}], $project)` both accept strings or label/value pairs. Initialize the binding to an option value or an empty string.
- `Form([fields], "Save", Action([@Run(save)]))` validates required fields on submit. `Button("Reset", Action([@Reset($name)]))` runs an action on click. Use `@Set($count, $count + 1)` for local changes.

## Live data

Use the `kv` tool to inspect or initialize shared JSON. Choose a stable `ui.storage` namespace such as `weekly-goals` so later cards and the agent can use the same data. Omission uses `surface:<message_id>`. Cards can only access their own namespace. All extensions and the agent can access all namespaces. Write one key per independent record. Local fields are temporary until submitted.

Use literal operation names. Queries run automatically, with fallback data as the third argument. Mutations run on an explicit action and expose `.status`, `.data` and `.error`. A write refreshes matching reads. Keep reads safe to repeat.

```text
root = Stack([Text("Weekly goals"), data, editor, reset])
$name = "Reading"
$count = 3
$unit = "pages"
$project = "personal"
$active = true
saved = Query("kv.get", {key:"goal"}, {found:false,value:null})
data = Text(saved.found ? saved.value.name : "No goal yet")
update = Mutation("kv.set", {key:"goal", value:{name:$name,count:$count,unit:$unit,project:$project,active:$active}})
editor = Form([Input("Goal", $name, true), Flex([NumberInput("Target", $count, true), Select("Unit", ["pages","hours"], $unit, true)], "row", 12, true, "end", "space-between"), Combobox("Project", [{label:"Personal",value:"personal"},{label:"Work",value:"work"}], $project, true), Checkbox("Active", $active)], "Save", Action([@Run(update)]))
reset = Button("Reset", Action([@Reset($name), @Reset($count)]))
```

Other operations include `rows = Query("kv.list", {prefix:"item:"}, {entries:[]})` and `remove = Mutation("kv.delete", {key:"goal"})`. Each entry has key, value and updated_at. A get returns found and value. Null is a valid stored value.

Discover functions with `extension(action="functions", id="time")` before binding. Use the registered kind, exact names, input fields and output schema. Queries run when arguments change and refresh on function mutations. For example, given matching functions on the time extension:

```text
root = Stack([Text(report.summary), Form([NumberInput("Hours", $hours, true)], "Record", Action([@Run(record)]))])
$hours = 1
report = Query("query", {extension:"time",name:"summary",arguments:{}}, {summary:""})
record = Mutation("mutation", {extension:"time",name:"add",arguments:{hours:$hours}})
```
