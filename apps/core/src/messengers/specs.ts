import type { ToolSpec } from '../models/index.ts'

export const sendSpec: ToolSpec = {
  name: 'send',
  description:
    'Send a message to people on a messenger. Give exactly one of reply (an m-token from a <message> tag: answers that message) or to (a d-token, home for every home destination, or a messenger URL such as a Discord channel link: posts plainly in that conversation), and text and/or files. At most 300 characters of text; split longer text into several sends. files: relative workspace file paths to attach (max 10 files, 10 MiB each, 25 MiB total). mention: user ids to mention; the system adds the mentions.',
  inputSchema:
    '{"type":"object","properties":{"text":{"type":"string","description":"Message text (at most 300 characters; optional when files are attached)"},"reply":{"type":"string","description":"m-token of the message to reply to"},"to":{"type":"string","description":"d-token of the conversation, home for every home destination, or a messenger URL such as a Discord channel or message link"},"mention":{"type":"array","items":{"type":"string"},"description":"User ids to mention"},"thread":{"type":"boolean","description":"thread: true moves the conversation into a thread started from the message you reply to; use it when an inline exchange turns into real work"},"files":{"type":"array","items":{"type":"string"},"maxItems":10,"description":"Relative paths to workspace files to attach (max 10 files, 10 MiB per file, 25 MiB total)"}}}',
}

export const reactSpec: ToolSpec = {
  name: 'react',
  description:
    'Add or remove one emoji reaction on the messenger message identified by reply (an m-token from a <message> tag).',
  inputSchema:
    '{"type":"object","properties":{"reply":{"type":"string","description":"m-token of the message to react to"},"emoji":{"type":"string","description":"Unicode emoji, like 👍 or ✅"},"remove":{"type":"boolean","description":"Remove the reaction instead of adding it"}},"required":["reply","emoji"]}',
}

export const renameThreadSpec: ToolSpec = {
  name: 'rename_thread',
  description:
    'Rename a messenger thread. Give exactly one of to (a d-token or messenger URL) or reply (an m-token from a <message> tag), plus the new name.',
  inputSchema:
    '{"type":"object","properties":{"to":{"type":"string","description":"d-token of the thread conversation, or a messenger URL"},"reply":{"type":"string","description":"m-token of a message whose conversation moved into a thread"},"name":{"type":"string","minLength":1,"maxLength":100,"description":"New thread name, 1-100 characters"}},"required":["name"]}',
}

export const lookupSpecs: ReadonlyArray<ToolSpec> = [
  {
    name: 'message',
    description:
      "Read one message: by link (a message link someone pasted), or by to (d-token or messenger URL) plus message id (ids appear in history/search results); channel: true means the thread's parent channel (d-token to only).",
    inputSchema:
      '{"type":"object","properties":{"link":{"type":"string"},"to":{"type":"string"},"message":{"type":"string"},"channel":{"type":"boolean","description":"Use the parent channel instead of the thread (d-token to only)"}}}',
  },
  {
    name: 'history',
    description:
      "Read earlier messages of a conversation (to = d-token or messenger URL), oldest first; channel: true reads the thread's parent channel instead (d-token to only). before: a message id to page further back. limit 1-50, default 20.",
    inputSchema:
      '{"type":"object","properties":{"to":{"type":"string","description":"d-token of the conversation, or a messenger URL such as a Discord channel or message link"},"channel":{"type":"boolean","description":"Use the parent channel instead of the thread (d-token to only)"},"before":{"type":"string","description":"Message id to page before"},"limit":{"type":"integer","minimum":1,"maximum":50}},"required":["to"]}',
  },
  {
    name: 'search',
    description:
      'Search messages containing query, in one conversation (to = d-token or messenger URL, channel: true for its parent channel, d-token only) or across a whole messenger (messenger = name, if supported). limit 1-50, default 20.',
    inputSchema:
      '{"type":"object","properties":{"query":{"type":"string"},"to":{"type":"string","description":"d-token of the conversation, or a messenger URL such as a Discord channel or message link"},"channel":{"type":"boolean","description":"Use the parent channel instead of the thread (d-token to only)"},"messenger":{"type":"string","description":"Messenger name for a messenger-wide lookup"},"limit":{"type":"integer","minimum":1,"maximum":50}},"required":["query"]}',
  },
  {
    name: 'participants',
    description:
      "Find people and their user ids, in one conversation (to; channel for the parent, d-token only) or across a whole messenger (messenger + query). Use the ids with send's mention.",
    inputSchema:
      '{"type":"object","properties":{"to":{"type":"string","description":"d-token of the conversation, or a messenger URL such as a Discord channel or message link"},"channel":{"type":"boolean","description":"Use the parent channel instead of the thread (d-token to only)"},"messenger":{"type":"string","description":"Messenger name for a messenger-wide lookup"},"query":{"type":"string"}}}',
  },
  {
    name: 'channels',
    description:
      'List visible servers, channels, and threads with ids and URLs. Filter with server and/or query; messenger defaults to the only messenger, or discord when several exist.',
    inputSchema:
      '{"type":"object","properties":{"messenger":{"type":"string","description":"Messenger name; defaults to the only messenger, or discord when several exist"},"server":{"type":"string","description":"Server name fragment or exact server id"},"query":{"type":"string","description":"Channel, thread, or server name fragment"}}}',
  },
]
