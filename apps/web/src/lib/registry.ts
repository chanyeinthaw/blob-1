import { scheduleTask } from '@effect/atom-react'
import { AtomRegistry } from 'effect/reactivity'

/** The app-wide atom registry, shared with React so data can be prefetched before render. */
export const registry = AtomRegistry.make({ scheduleTask, defaultIdleTTL: 400 })
