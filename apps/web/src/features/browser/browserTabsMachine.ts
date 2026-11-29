import { Api, type ApiError } from '@blob-1/client/api'
import { type BrowserTab, BrowserTabs } from '@blob-1/contracts'
import { Machine } from '@typeonce/effect-machine'
import { Effect, Schema } from 'effect'

import { Notify } from '~/lib/notify'

const MutationKind = Schema.Literals(['open', 'keep', 'close', 'take', 'release'])
type MutationKind = typeof MutationKind.Type

interface MutationInput {
  readonly kind: MutationKind
  readonly tab: string | null
  readonly url: string | null
  readonly tabs: ReadonlyArray<BrowserTab>
}

const upsertTab = (tabs: ReadonlyArray<BrowserTab>, tab: BrowserTab): ReadonlyArray<BrowserTab> =>
  tabs.some(entry => entry.tab === tab.tab)
    ? tabs.map(entry => (entry.tab === tab.tab ? tab : entry))
    : [...tabs, tab]

const mutationEffect = (
  input: MutationInput,
): Effect.Effect<ReadonlyArray<BrowserTab>, ApiError, Api> => {
  switch (input.kind) {
    case 'open':
      return Effect.map(
        Effect.flatMap(Api, api => api.request('browser.open', { url: input.url ?? undefined })),
        tab => upsertTab(input.tabs, tab),
      )
    case 'keep':
      return Effect.map(
        Effect.flatMap(Api, api => api.request('browser.keep', { tab: input.tab ?? '' })),
        tab => upsertTab(input.tabs, tab),
      )
    case 'close':
      return Effect.map(
        Effect.flatMap(Api, api => api.request('browser.close', { tab: input.tab ?? '' })),
        reply => reply.tabs,
      )
    case 'take':
      return Effect.map(
        Effect.flatMap(Api, api => api.request('browser.control.take', { tab: input.tab ?? '' })),
        tab => upsertTab(input.tabs, tab),
      )
    case 'release':
      return Effect.map(
        Effect.flatMap(Api, api =>
          api.request('browser.control.release', { tab: input.tab ?? '' }),
        ),
        tab => upsertTab(input.tabs, tab),
      )
  }
}

const fetchBrowserTabs = Effect.gen(function* () {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api
    .request('browser.tabs', {})
    .pipe(Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))))
})

const runMutation = Effect.fn('BrowserTabs.runMutation')(function* (input: MutationInput) {
  const notify = yield* Notify
  return yield* mutationEffect(input).pipe(
    Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))),
  )
})

export const BrowserTabsInput = BrowserTabs
export type BrowserTabsInput = typeof BrowserTabs.Type

export const BrowserTabsStates = Machine.state({
  type: 'parallel',
  fields: {
    data: BrowserTabs,
    mutationSeq: Schema.Finite,
  },
  states: {
    Sync: {
      states: {
        Idle: {},
        Refreshing: { fields: { mutationSeq: Schema.Finite } },
      },
    },
    Mutation: {
      states: {
        Idle: {},
        Working: {
          fields: {
            kind: MutationKind,
            tab: Schema.NullOr(Schema.String),
            url: Schema.NullOr(Schema.String),
          },
        },
      },
    },
  },
})

export const BrowserTabsEvents = Machine.events({
  Refresh: {},
  OpenTab: { url: Schema.NullOr(Schema.String) },
  KeepTab: { tab: Schema.String },
  CloseTab: { tab: Schema.String },
  TakeControl: { tab: Schema.String },
  ReleaseControl: { tab: Schema.String },
})

const startMutation = (
  root: { readonly data: BrowserTabs; readonly mutationSeq: number },
  target: {
    readonly kind: MutationKind
    readonly tab: string | null
    readonly url: string | null
  },
) => ({
  target,
  update: { ...root, mutationSeq: root.mutationSeq + 1 },
})

/** Owns bot browser-tab data and every mutation that changes tab ownership or control. */
export const BrowserTabsMachine = Machine.make({
  id: 'BrowserTabs',
  root: BrowserTabsStates,
  events: BrowserTabsEvents,
  input: BrowserTabsInput,
  effects: { fetchBrowserTabs, runMutation },
}).handle({
  root: ({ input }) => ({ data: input, mutationSeq: 0 }),
  states: {
    Sync: {
      initial: { target: 'Sync.Idle' },
      states: {
        Idle: {
          on: {
            Refresh: {
              target: 'Sync.Refreshing',
              data: ({ root }) => ({ mutationSeq: root.mutationSeq }),
            },
          },
        },
        Refreshing: {
          invoke: {
            src: 'fetchBrowserTabs',
            onDone: {
              target: 'Sync.Idle',
              update: 'root',
              data: ({ root, state, output }) => ({
                target: undefined,
                update:
                  output === null || state.mutationSeq !== root.mutationSeq
                    ? root
                    : { ...root, data: output },
              }),
            },
          },
        },
      },
    },
    Mutation: {
      initial: { target: 'Mutation.Idle' },
      states: {
        Idle: {
          on: {
            OpenTab: {
              target: 'Mutation.Working',
              update: 'root',
              data: ({ root, event }) =>
                startMutation(root, { kind: 'open', tab: null, url: event.url }),
            },
            KeepTab: {
              target: 'Mutation.Working',
              update: 'root',
              data: ({ root, event }) =>
                startMutation(root, { kind: 'keep', tab: event.tab, url: null }),
            },
            CloseTab: {
              target: 'Mutation.Working',
              update: 'root',
              data: ({ root, event }) =>
                startMutation(root, { kind: 'close', tab: event.tab, url: null }),
            },
            TakeControl: {
              target: 'Mutation.Working',
              update: 'root',
              data: ({ root, event }) =>
                startMutation(root, { kind: 'take', tab: event.tab, url: null }),
            },
            ReleaseControl: {
              target: 'Mutation.Working',
              update: 'root',
              data: ({ root, event }) =>
                startMutation(root, { kind: 'release', tab: event.tab, url: null }),
            },
          },
        },
        Working: {
          invoke: {
            src: 'runMutation',
            input: ({ root, state }) => ({
              kind: state.kind,
              tab: state.tab,
              url: state.url,
              tabs: root.data.tabs,
            }),
            onDone: {
              target: 'Mutation.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: output === null ? root : { ...root, data: { ...root.data, tabs: output } },
              }),
            },
          },
        },
      },
    },
  },
})
