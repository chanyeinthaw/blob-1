import { Api, request } from '@blob-1/client/api'
import { Effect } from 'effect'
import { Atom } from 'effect/reactivity'

import { Notify } from '~/lib/notify'
import { AppRuntime } from '~/lib/runtime'

/** Loads and caches the bot's skills list across tab switches. */
export const skillsPageAtom = AppRuntime.atom(request('skills.list', {})).pipe(Atom.keepAlive)

/** Loads and caches the full markdown content and file list for one skill. */
export const skillDetailAtomFor = Atom.family((name: string) =>
  AppRuntime.atom(request('skills.read', { name })).pipe(Atom.keepAlive),
)

/** Scans a GitHub repository URL/path for importable skills. */
export const githubPreviewAtom = AppRuntime.fn(
  Effect.fn('Skills.githubPreview')(function* (args: {
    readonly url: string
    readonly path: string
  }) {
    const api = yield* Api
    return yield* api.request('skills.githubPreview', args)
  }),
)

/** Imports selected skill folders from a scanned GitHub repository. */
export const githubImportAtom = AppRuntime.fn(
  Effect.fn('Skills.githubImport')(function* (args: {
    readonly repo: string
    readonly commit: string
    readonly folders: ReadonlyArray<string>
  }) {
    const api = yield* Api
    const notify = yield* Notify
    const res = yield* api.request('skills.githubImport', args)
    yield* notify.success(`Imported ${res.imported.length} skill(s)`)
    return res
  }),
)
