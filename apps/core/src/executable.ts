export const compiledExecutable = Bun.embeddedFiles.length > 0
export const pluginHostSubcommand = '__blob-1-plugin-host'
export const embeddedAssetPath = (name: string) => `${import.meta.dir}/embedded/${name}`
