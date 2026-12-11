import { Schema } from 'effect'

export const PluginManifest = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  requiredSecrets: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
})
export type PluginManifest = typeof PluginManifest.Type

export const requiredSecretNames = (manifest: PluginManifest) =>
  Object.keys(manifest.requiredSecrets ?? {}).toSorted()
