import { Api, apiLayer } from '@blob-1/client/api'
import { mockTransport } from '@blob-1/client/mock'
import { sessionLive, sessionMock } from '@blob-1/client/session'
import { wsTransport } from '@blob-1/client/ws'
import { AtomMachine } from '@typeonce/effect-machine/reactivity'
import { Effect, Layer, Stream } from 'effect'
import { Atom } from 'effect/reactivity'

import { notifyLive } from './notify'

const isMock = import.meta.env.VITE_MOCK === '1'

export const sessionLayer = isMock ? sessionMock : sessionLive

const sharedApiLayer = apiLayer.pipe(Layer.provide(isMock ? mockTransport : wsTransport))

export const AppLayer = Layer.mergeAll(sharedApiLayer, sessionLayer, notifyLive)

export const AppRuntime = Atom.runtime(AppLayer)

export const MachineAtoms = AtomMachine.bind(AppRuntime)

const changeCountFamily = Atom.family((topic: string) => {
  const counter = AppRuntime.atom(
    Stream.unwrap(
      Effect.map(Api, api =>
        api.changes.pipe(
          Stream.filter(change => change.type === 'resync' || change.topic === topic),
          Stream.scan(
            () => 0,
            (count: number) => count + 1,
          ),
        ),
      ),
    ),
  )
  return topic.startsWith('app-kv:') || topic.startsWith('mini-app:')
    ? counter
    : Atom.keepAlive(counter)
})

export const changeCountAtom = (topic: string) => changeCountFamily(topic)
