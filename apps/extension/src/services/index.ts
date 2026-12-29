import type { Service } from '../core/service.ts'
import { slack } from './slack/service.ts'

export const services: ReadonlyArray<Service> = [slack]
