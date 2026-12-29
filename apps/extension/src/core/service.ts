import type { BridgeMessage, BridgePerson } from '@blob-1/contracts/bridge'

/** What is known of a room. `name` is as it should show, such as `#general`, and a direct one is named after its `person`. */
export type Room = Readonly<{ name: string; direct: boolean; person?: string | undefined }>

/** What is known of an account so far. */
export type Known = Readonly<{
  name: string
  url: string
  me: BridgePerson | undefined
  people: ReadonlyMap<string, BridgePerson>
  rooms: ReadonlyMap<string, Room>
}>

export type RoomChange = Readonly<{ id: string; room: Room; gone: boolean }>

/** What one piece of a page's data says. */
export type Reading = Readonly<{
  account?:
    | Readonly<{
        name?: string | undefined
        url?: string | undefined
        me?: BridgePerson | undefined
      }>
    | undefined
  people: ReadonlyArray<BridgePerson>
  rooms: ReadonlyArray<RoomChange>
  /** Whether `rooms` are all there are. */
  isAllRooms: boolean
  /** Their rooms and authors are filled in from what is known. */
  messages: ReadonlyArray<
    Omit<BridgeMessage, 'room' | 'author'> & { roomId: string; author: BridgePerson }
  >
}>

/**
 * A messenger the extension can read. To add one, make a folder with `service.ts` and `page.ts`, and list it in
 * `services/index.ts`. `page.ts` runs in the site itself, before its own scripts, and tells of what it hears with
 * `core/page.ts`; `read` turns that into messages.
 */
export interface Service {
  readonly id: string
  readonly name: string
  /** Where `page.ts` runs. */
  readonly pages: ReadonlyArray<string>
  /** Where the extension may look at tabs, to tell when the owner is signed out. */
  readonly hosts: ReadonlyArray<string>
  /** The address of an account, or where to sign in. */
  readonly open: (account: string | undefined) => string
  readonly isSignedOut: (url: URL) => boolean
  readonly read: (data: string, known: Known) => Reading
}
