import { definePlugin } from '@oxlint/plugins'

import namespaceNodeImports from './rules/namespace-node-imports.ts'
import noGlobalProcessRuntime from './rules/no-global-process-runtime.ts'
import noInlineSchemaCompile from './rules/no-inline-schema-compile.ts'
import noManualEffectRuntimeInTests from './rules/no-manual-effect-runtime-in-tests.ts'
import { noServiceConstructorImportsRule } from './rules/no-service-constructor-imports.ts'
import preferCatchTags from './rules/prefer-catch-tags.ts'
import preferEffectFn from './rules/prefer-effect-fn.ts'

export default definePlugin({
  meta: {
    name: 'effect-local',
  },
  rules: {
    'namespace-node-imports': namespaceNodeImports,
    'no-global-process-runtime': noGlobalProcessRuntime,
    'no-inline-schema-compile': noInlineSchemaCompile,
    'no-manual-effect-runtime-in-tests': noManualEffectRuntimeInTests,
    'no-service-constructor-imports': noServiceConstructorImportsRule,
    'prefer-catch-tags': preferCatchTags,
    'prefer-effect-fn': preferEffectFn,
  },
})
