import type { ChangeTopic } from '@blob-1/contracts'
import { AtomMachine } from '@typeonce/effect-machine/reactivity'
import { Effect, Layer, Stream } from 'effect'
import { Atom } from 'effect/reactivity'

import { Api, apiLayer, type DataEvent } from './client/api.ts'
import { mockTransport } from './client/mock.ts'
import { wsTransport } from './client/ws.ts'
import { notifyLive } from './notify.ts'

const isMock = import.meta.env.VITE_MOCK === '1'

const sharedApiLayer = apiLayer.pipe(Layer.provide(isMock ? mockTransport : wsTransport))

const AppLayer = Layer.mergeAll(sharedApiLayer, notifyLive)

export const AppRuntime = Atom.runtime(AppLayer)

export const MachineAtoms = AtomMachine.bind(AppRuntime)

const matchesTopic = (event: DataEvent, topic: ChangeTopic) =>
  event.type === 'resync' || (event.type === 'changed' && event.topic === topic)

const matchesChat = (event: DataEvent, agentId: string) =>
  event.type === 'resync' ||
  ((event.type === 'webMessage' || event.type === 'typing' || event.type === 'activity') &&
    event.agentId === agentId)

const countEvents = (filter: (event: DataEvent) => boolean) =>
  AppRuntime.atom(
    Stream.unwrap(
      Effect.map(Api, api =>
        api.events.pipe(
          Stream.filter(filter),
          Stream.scan(
            () => 0,
            (count: number) => count + 1,
          ),
        ),
      ),
    ),
  ).pipe(Atom.keepAlive)

const changeCountFamily = Atom.family((topic: ChangeTopic) =>
  countEvents(event => matchesTopic(event, topic)),
)

const chatEventCountFamily = Atom.family((agentId: string) =>
  countEvents(event => matchesChat(event, agentId)),
)

export const changeCountAtom = (topic: ChangeTopic) => changeCountFamily(topic)

export const chatEventCountAtom = (agentId: string) => chatEventCountFamily(agentId)
