import { Atom } from 'effect/reactivity'

import { request } from '~/lib/client/api.ts'
import { AppRuntime } from '~/lib/runtime.ts'

export const providersAtom = AppRuntime.atom(request('providers.list', {})).pipe(Atom.keepAlive)
export const catalogAtom = AppRuntime.atom(request('models.catalog', {})).pipe(Atom.keepAlive)
export const rolesAtomFor = Atom.family((agentId: string) =>
  AppRuntime.atom(request('agents.models.get', { agentId })).pipe(Atom.keepAlive),
)
export const pluginsAtomFor = Atom.family((agentId: string) =>
  AppRuntime.atom(request('plugins.list', { agentId })).pipe(Atom.keepAlive),
)
