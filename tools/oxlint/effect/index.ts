import noRawMcpRegistration from "./rules/no-raw-mcp-registration.ts";
import preferEffectFn from "./rules/prefer-effect-fn.ts";
import noRealTimeWaitInTests from "./rules/no-real-time-wait-in-tests.ts";
import noTestTimeoutOrUnreasonedSkip from "./rules/no-test-timeout-or-unreasoned-skip.ts";
import noPollingLoopInTests from "./rules/no-polling-loop-in-tests.ts";
import noWallClockInTests from "./rules/no-wall-clock-in-tests.ts";
import namespaceNodeImports from "./rules/namespace-node-imports.ts";
import { noServiceConstructorImportsRule } from "./rules/no-service-constructor-imports.ts";
import { definePlugin } from '@oxlint/plugins'

import noGlobalProcessRuntime from './rules/no-global-process-runtime.ts'
import noInlineSchemaCompile from './rules/no-inline-schema-compile.ts'
import noManualEffectRuntimeInTests from './rules/no-manual-effect-runtime-in-tests.ts'
import preferCatchTags from './rules/prefer-catch-tags.ts'

export default definePlugin({
  meta: {
    name: 'effect-local',
  },
  rules: {
    "no-raw-mcp-registration": noRawMcpRegistration,
    "prefer-effect-fn": preferEffectFn,
    "no-real-time-wait-in-tests": noRealTimeWaitInTests,
    "no-test-timeout-or-unreasoned-skip": noTestTimeoutOrUnreasonedSkip,
    "no-polling-loop-in-tests": noPollingLoopInTests,
    "no-wall-clock-in-tests": noWallClockInTests,
    "namespace-node-imports": namespaceNodeImports,
    "no-service-constructor-imports": noServiceConstructorImportsRule,
    'no-global-process-runtime': noGlobalProcessRuntime,
    'no-inline-schema-compile': noInlineSchemaCompile,
    'no-manual-effect-runtime-in-tests': noManualEffectRuntimeInTests,
    'prefer-catch-tags': preferCatchTags,
  },
})
