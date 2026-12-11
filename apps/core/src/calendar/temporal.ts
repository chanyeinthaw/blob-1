export interface TemporalPlainDateTime {
  readonly year: number
  readonly month: number
  readonly day: number
  readonly hour: number
  readonly minute: number
  readonly second: number
  readonly dayOfWeek: number
  add(duration: { readonly seconds?: number; readonly days?: number }): TemporalPlainDateTime
  toZonedDateTime(
    timeZone: string,
    options?: { readonly disambiguation?: 'compatible' | 'earlier' | 'later' | 'reject' },
  ): TemporalZonedDateTime
  toString(): string
}

interface TemporalZonedDateTime {
  readonly epochNanoseconds: bigint
  readonly epochMilliseconds: number
  readonly dayOfWeek: number
  readonly year: number
  readonly month: number
  readonly day: number
  readonly hour: number
  readonly minute: number
  readonly second: number
  toPlainDateTime(): TemporalPlainDateTime
  toString(): string
}

export interface TemporalInstant {
  readonly epochNanoseconds: bigint
  readonly epochMilliseconds: number
  toZonedDateTimeISO(timeZone: string): TemporalZonedDateTime
  toString(): string
}

interface TemporalApi {
  readonly PlainDateTime: {
    from(
      value:
        | string
        | {
            readonly year: number
            readonly month: number
            readonly day: number
            readonly hour?: number
            readonly minute?: number
            readonly second?: number
          },
      options?: { readonly overflow?: 'constrain' | 'reject' },
    ): TemporalPlainDateTime
  }
  readonly Instant: {
    from(value: string): TemporalInstant
    fromEpochNanoseconds(value: bigint): TemporalInstant
  }
  readonly Now: {
    instant(): TemporalInstant
  }
}

declare global {
  var Temporal: TemporalApi | undefined
}

const temporalApi = globalThis.Temporal

if (temporalApi === undefined) {
  throw new Error('Temporal is required')
}

export const temporal = temporalApi
