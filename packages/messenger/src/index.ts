export {
  MessengerRegistry,
  type Messenger,
  type Transport,
  type MessengerHandler,
} from './registry.ts'
export { extensionMessenger } from './extensionMessenger.ts'
export { webMessenger, receiveWebMessage } from './webMessenger.ts'
export { destination, resolveTarget, type Input } from './routing.ts'
export { isLookup } from './lookup.ts'
