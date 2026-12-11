declare const __BLOB_1_VERSION__: string

// Baked in by scripts/build-agent.ts via bun build --define; dev runs and
// builds without BLOB_1_VERSION get the development version.
export const VERSION: string =
  typeof __BLOB_1_VERSION__ === 'string' ? __BLOB_1_VERSION__ : '0.0.0-dev'
