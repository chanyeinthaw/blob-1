/** Made-up messages in pairs: the line that stands for both, what you said, what Blob-1 said. */
const PAIRS = [
  [
    'Staging got its own database. The old one is read-only.',
    'Move staging to its own database before the launch.',
    'Done. The old one is read-only now.',
  ],
  [
    'No Friday deploys, after one cost a weekend. Thursday at 10 instead.',
    'Never deploy on a Friday. Last time took the whole weekend.',
    'I moved the weekly deploy to Thursday at 10.',
  ],
  [
    'Mira approves pricing changes and was asked about the new page.',
    'Mira signs off on anything that touches pricing.',
    'I asked Mira about the new pricing page.',
  ],
  [
    'Backups count once restored. The last one had all 41 tables.',
    'Restore the backup somewhere before we trust it.',
    'Restored on a spare machine. All 41 tables match.',
  ],
  [
    'The Fedora install error was a missing library. Fixed.',
    'Two people cannot install on Fedora. Find out why.',
    'A library was missing. The installer adds it now.',
  ],
  [
    'The weekly update is drafted on Fridays at 4, in five lines.',
    'Draft the weekly update for me. Five lines at most.',
    'I will have it ready every Friday at 4.',
  ],
  [
    'The planning call is on Thursdays now, at Jonas’s request.',
    'Jonas wants the planning call on Thursday.',
    'Moved, and everyone has the new time.',
  ],
  [
    'Refunds over 200 wait for a yes from Mira.',
    'Refunds over 200 need a yes from Mira first.',
    'Two are waiting. I sent both to Mira.',
  ],
  [
    'Search was slow for want of an index. It takes 80 ms now.',
    'Search feels slow since Monday.',
    'An index was gone. It is back, and search takes 80 ms.',
  ],
  [
    'Logs are kept for 30 days, which freed 60 GB.',
    'Keep logs for 30 days, not forever.',
    'Set. That freed 60 GB.',
  ],
  [
    'API keys rotate every quarter. The next time is April 1.',
    'Rotate the API keys every quarter.',
    'Scheduled. The next one is on April 1.',
  ],
  [
    'Invoices go to the new address, from March on.',
    'Send invoices to the new address from March.',
    'Changed. The February one went to the old address.',
  ],
  [
    'The setup guide starts with the installer and is half as long.',
    'The setup guide is too long. Start with the installer.',
    'It is half as long now, and starts there.',
  ],
  [
    'The status page is public and checked every minute.',
    'Make the status page public.',
    'It is up, and checks every minute.',
  ],
  [
    'Jonas is on call for the first week of May.',
    'I am away in the first week of May.',
    'Jonas takes your on-call days.',
  ],
  [
    'The launch is on the 14th. Everything moved with it.',
    'The launch moves to the 14th.',
    'I moved the four things that depend on it.',
  ],
] as const

/** One line for all of it, then for each half, and so on down to every single message. */
export const MEMORY: ReadonlyArray<ReadonlyArray<string>> = [
  [
    'Deploys, backups and keys have firm rules. Mira decides on pricing and refunds. The launch is on the 14th, and Jonas covers early May.',
  ],
  [
    'Deploys go out on Thursdays, backups are tested by restoring them, and Mira approves pricing and refunds.',
    'Search is fast again, keys rotate every quarter, and the launch is on the 14th.',
  ],
  [
    'Staging stands alone, no Friday deploys, and Mira approves pricing.',
    'Fedora installs work, updates go out on Fridays, big refunds need Mira.',
    'Search takes 80 ms, logs stay 30 days, keys rotate each quarter.',
    'The guide is shorter, the status page is public, the launch is on the 14th.',
  ],
  [
    'Staging has its own database. Deploys go out on Thursday at 10.',
    'Mira approves pricing. Backups count once they are restored.',
    'Fedora installs work again. The weekly update is ready on Fridays.',
    'Planning is on Thursdays. Refunds over 200 need Mira.',
    'Search takes 80 ms with its index back. Logs stay 30 days.',
    'Keys rotate every quarter. Invoices go to the new address.',
    'The guide starts with the installer. The status page is public.',
    'Jonas is on call in early May. The launch is on the 14th.',
  ],
  PAIRS.map(([line]) => line),
  PAIRS.flatMap(([, you, blob]) => [you, blob]),
]
