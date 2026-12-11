import type { ToolSpec } from '../models/index.ts'

export const scheduleToolSpecs: ReadonlyArray<ToolSpec> = [
  {
    name: 'schedule',
    description: 'Schedule a message at a time or on a cron schedule.',
    inputSchema:
      '{"type":"object","properties":{"text":{"type":"string"},"at":{"type":"string"},"cron":{"type":"string"},"tz":{"type":"string"},"to":{"type":"string"},"reply":{"type":"string"}},"required":["text"]}',
  },
  {
    name: 'unschedule',
    description: 'Remove a schedule by id.',
    inputSchema: '{"type":"object","properties":{"id":{"type":"string"}},"required":["id"]}',
  },
  {
    name: 'schedules',
    description: 'List schedules.',
    inputSchema: '{"type":"object","properties":{}}',
  },
]

export const watchToolSpecs: ReadonlyArray<ToolSpec> = [
  {
    name: 'watch',
    description: 'Keep an eye on something.',
    inputSchema:
      '{"type":"object","properties":{"text":{"type":"string"},"to":{"type":"string"},"reply":{"type":"string"},"until":{"type":"string"}},"required":["text"]}',
  },
  {
    name: 'unwatch',
    description: 'Remove a watch.',
    inputSchema: '{"type":"object","properties":{"id":{"type":"string"}},"required":["id"]}',
  },
  {
    name: 'watches',
    description: 'List watches.',
    inputSchema: '{"type":"object","properties":{}}',
  },
]

export const checkinToolSpec: ToolSpec = {
  name: 'checkin',
  description:
    "Show, configure, or turn off the recurring check-in. Intervals are at least 5 minutes; days use comma-separated day names, daily, or weekdays; hours use HH-HH in local time. Updates are partial when a check-in already exists, so omitted fields keep their current values. Turning discord_inbox off clears pending Discord inbox messages. Only run set or off when asked from a DM, web chat, or the bot's home channel.",
  inputSchema:
    '{"type":"object","properties":{"action":{"type":"string","enum":["show","set","off"],"description":"What to do"},"every":{"oneOf":[{"type":"string","description":"Interval such as 30m, 1h or 4h (minimum 5m)"},{"type":"integer","minimum":300,"description":"Interval in seconds (minimum 300)"}]},"days":{"type":"string","description":"Comma-separated days (mon,tue,...), daily, or weekdays"},"hours":{"type":"string","description":"Active local hours as HH-HH, such as 09-22"},"discord_inbox":{"type":"boolean","description":"Whether check-ins summarize the Discord inbox (default true for a new check-in)"}},"required":["action"]}',
}

export const settingsToolSpec: ToolSpec = {
  name: 'settings',
  description: 'Show the bot timezone or set it with set_timezone.',
  inputSchema:
    '{"type":"object","properties":{"action":{"type":"string","enum":["show","set_timezone"],"description":"What to do"},"timezone":{"type":"string","description":"IANA timezone such as Asia/Tokyo or UTC"}},"required":["action"]}',
}
