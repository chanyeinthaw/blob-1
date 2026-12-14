import { Predicate, Schema } from 'effect'
export const str = (p: Schema.JsonObject, key: string, fallback = '') =>
  Predicate.isString(p[key]) ? p[key] : fallback
export const num = (p: Schema.JsonObject, key: string, fallback = 0) =>
  Predicate.isNumber(p[key]) ? p[key] : fallback
export const params = Schema.decodeUnknownEffect(Schema.JsonObject)
