import { defineConfig } from 'vite-plus'
import { coreFiles, dashboardDir } from './src/assetPaths.ts'

const assets = [coreFiles.schema, coreFiles.protocol, 'skills', dashboardDir].map(
  file => '--asset ' + file,
)

export default defineConfig({
  run: {
    tasks: {
      build: {
        command: [
          'bun build --compile src/main.ts --outfile dist/blob-1',
          '--no-compile-autoload-dotenv --no-compile-autoload-bunfig',
          ...assets,
        ].join(' '),
        dependsOn: ['@blob-1/web#build'],
        cache: false,
      },
    },
  },
})
