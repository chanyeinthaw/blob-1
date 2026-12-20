import { defineConfig } from 'vite-plus'

const isElectronExternal = (id: string) => id === 'electron' || id.startsWith('electron/')

export default defineConfig({
  pack: [
    {
      format: 'cjs',
      outDir: 'dist-electron',
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: '.cjs' }),
      outputOptions: { codeSplitting: false },
      entry: ['src/main.ts'],
      clean: true,
      deps: {
        alwaysBundle: id => !id.startsWith('node:') && !isElectronExternal(id),
        neverBundle: isElectronExternal,
        onlyBundle: false,
      },
    },
    {
      format: 'cjs',
      outDir: 'dist-electron',
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: '.cjs' }),
      outputOptions: { codeSplitting: false },
      entry: ['src/preload.ts'],
      clean: false,
      deps: {
        alwaysBundle: id => !id.startsWith('node:') && !isElectronExternal(id),
        neverBundle: isElectronExternal,
        onlyBundle: false,
      },
    },
  ],
})
