import { request } from '~/lib/client/api.ts'
import { AppRuntime } from '~/lib/runtime.ts'
import { Atom } from 'effect/reactivity'

export const agentsListAtom = AppRuntime.atom(request('agents.list', {})).pipe(Atom.keepAlive)
