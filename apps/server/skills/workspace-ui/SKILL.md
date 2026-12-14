---
name: workspace-ui
description: Manage tabs, launch Mini Apps and send OpenUI charts, tables and forms.
---

# Chat and tabs

Use text for a short answer, built-in controls for settings and OpenUI for charts, tables or forms. Keep credentials out of chat, generated UI and App KV.

Chat fills the screen when no tabs are open. Opening a tab moves chat to the left. You can manage tabs directly during requests and proactive check-ins.

- Call `workspace(action="inspect")` for the ordered list in `panels` and the active tab ID.
- Open the Apps tab with `workspace(action="open", ui={"component":"Launchpad"})` or reopen a message with `workspace(action="open", message=42)`.
- Use `focus` or `close` with a tab `id`. Use `workspace(action="reorder", order=["ui-42","Schedules"])` to put those tabs first. Other tabs follow in their existing order.
- Use `update` with an open OpenUI tab's `id` and full replacement `content`. The original message reopens the updated UI.

Use `send` with the web message’s `reply` token or a web destination in `to`. Include text, ui or both. Built-ins and Mini Apps open automatically. For a larger visualization use `display: "tab"`. For example

```json
{"reply":"m42","text":"Sales fell 4% this week.","ui":{"component":"OpenUI","display":"tab","title":"Sales","content":"root = Stack([Metric(\"Weekly sales\", \"$960\")])"}}
```

For a reusable tool or custom interaction, check `extension(action="list")` for an existing `app`. Pass `{"component":"MiniApp","id":"notes","params":{"note":3}}` as ui. Parameters are optional. Each extension has one Mini App and reopening it reuses its tab. Delegate development to a task with the extension-dev skill.

For built-in settings pass `{"component":"ModelCatalog","enabled":true}` as `ui`. Omit enabled for all models. Other components are Providers, ModelRoles, General, Skills, Secrets, Schedules, Extensions (Task Manager), MCP, and Backups. Providers accepts API keys directly. ModelCatalog edits image support, enablement and context limits.

For a one-off interactive view set `component: "OpenUI"`, a concise `title`, and `content` containing plain OpenUI Lang. Set `display: "tab"` for larger views. Otherwise the default is inline. Use one statement per line, starting with `root = Stack([...])`. Use only the components and data operations below. No scripts or external resources.

## Layout and display

- `Stack([children])` lays out a column.
- `Flex([children], "row", 12, true, "center", "space-between")` takes children, direction, pixel gap, wrap, align-items and justify-content. Only children are required. Direction is row or column, optionally suffixed with -reverse. Align accepts start, center, end, stretch or baseline. Justify accepts start, center, end, space-between, space-around or space-evenly. Flex containers can nest.
- `Text("plain text")`, `Metric("label", "formatted value")`, `Bars(["label"], [3])` with nonnegative numbers, `Table(["heading"], [["cell"]])`.
- `Open("Choose models", "ModelCatalog")` opens built-in controls. `Reply("suggested answer")` fills the composer for owner review.

## Forms and state

Declare local state with `$name = ""`, `$count = 1` or `$active = false`. Pass the variable directly to bind a field. Fields take a label, a binding and an optional required flag. Select and Combobox also take options before the binding.

- `Input("Name", $name, true)`, `NumberInput("Count", $count)`, `Checkbox("Active", $active)`.
- `Select("Unit", ["pages","hours"], $unit)` and searchable `Combobox("Project", [{label:"Work",value:"work"}], $project)` both accept strings or label/value pairs. Initialize the binding to an option value or an empty string.
- `Form([fields], "Save", Action([@Run(save)]))` validates required fields on submit. `Button("Reset", Action([@Reset($name)]))` runs an action on click. Use `@Set($count, $count + 1)` for local changes.

## Live data

Use the `kv` tool to inspect or initialize shared JSON. Choose a stable `ui.storage` namespace such as `weekly-goals` so later tabs and the agent can use the same data. Omission uses `surface:<message_id>`. Tabs can only access their own namespace. All extensions and the agent can access all namespaces. Write one key per independent record. Local fields are temporary until submitted.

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
