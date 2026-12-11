import { Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'

import { Calendar } from '../calendar/Calendar.ts'
import { instructionsTool, mcpConfigTool, statusTool } from '../config/index.ts'
import { memoryTools, renderTaskZoom } from '../loops/memoryTools.ts'
import { Memory } from '../memory/index.ts'
import { mcpToolsFor, McpPool } from '../mcp/index.ts'
import { Messengers } from '../messengers/index.ts'
import { pluginTool, PluginRuntime, Plugins } from '../plugins/index.ts'
import { SecretTools } from '../secrets/index.ts'
import { manageSkillsTool, Skills } from '../skills/index.ts'
import { storeError } from '../store/errors.ts'
import { TaskSessionStore } from '../tasks/index.ts'
import { Toolkit, ToolError, type Tool, type ToolContext } from '../toolkit/Tool.ts'
import { bashTool, editTool, readTool, writeTool } from '../workspace/index.ts'

export interface AgentToolkitConfig {
  readonly agentId: string
  readonly dataDir: string
}

interface DisabledRow {
  readonly server_id: string
}

const asToolError = (error: { readonly message: string }) =>
  new ToolError({ message: error.message })

const mcpTool = (
  name: string,
  description: string,
  inputSchema: string,
  execute: (
    name: string,
    argumentsJson: string,
  ) => Effect.Effect<
    { readonly content: string; readonly images?: never } | undefined,
    { readonly message: string }
  >,
) => {
  const tool: Tool = {
    spec: { name, description, inputSchema },
    scopes: ['task'],
    run: (args, _context) =>
      execute(name, args).pipe(
        Effect.map(outcome => ({ content: outcome?.content ?? `unknown MCP tool ${name}` })),
        Effect.mapError(asToolError),
      ),
  }
  return tool
}

export const agentToolkitLayer = (config: AgentToolkitConfig) =>
  Layer.effect(
    Toolkit,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const memory = yield* Memory
      const calendar = yield* Calendar
      const messengers = yield* Messengers
      const skills = yield* Skills
      const plugins = yield* Plugins
      const pluginRuntime = yield* PluginRuntime
      const pool = yield* McpPool
      const secretTools = yield* SecretTools
      const taskSessionStore = yield* TaskSessionStore
      const mcpConfig = yield* mcpConfigTool
      const instructions = yield* instructionsTool
      const status = yield* statusTool

      const zoomTask = Effect.fn('Toolkit.zoomTask')(function* (name: string, offset: number) {
        const session = yield* taskSessionStore
          .load(config.agentId, `task:${name}`)
          .pipe(Effect.mapError(asToolError))
        if (session === undefined) {
          return yield* new ToolError({ message: `unknown task ${name}` })
        }
        return renderTaskZoom(session, offset)
      })
      const memoryToolset = memoryTools({ memory, zoomTask })

      const expandSend = (tool: Tool) =>
        tool.spec.name === 'send'
          ? {
              ...tool,
              run: Effect.fn('Toolkit.expandSend.run')(function* (
                args: string,
                context: ToolContext,
              ) {
                const expanded = yield* secretTools.expandSendShares(args)
                return yield* tool.run(expanded, context)
              }),
            }
          : tool

      const disabledServers = sql<DisabledRow>`
        SELECT server_id FROM agent_mcp_disabled
        WHERE agent_id = ${config.agentId}
      `.pipe(
        Effect.map(rows => new Set(rows.map(row => row.server_id))),
        Effect.mapError(storeError('Toolkit.disabledServers')),
        Effect.orDie,
      )

      const mcpTools = Effect.gen(function* () {
        const disabled = yield* disabledServers
        const mcp = yield* mcpToolsFor(disabled).pipe(Effect.provideService(McpPool, pool))
        const specs = yield* mcp.specs
        return specs.map(spec =>
          mcpTool(spec.name, spec.description, spec.inputSchema, (name, args) =>
            mcp
              .execute(name, args)
              .pipe(
                Effect.map(outcome =>
                  outcome === undefined ? undefined : { content: outcome.content },
                ),
              ),
          ),
        )
      })

      const coreTaskTools: ReadonlyArray<Tool> = [
        ...memoryToolset,
        readTool,
        writeTool,
        editTool,
        bashTool,
        secretTools.requestSecret,
        secretTools.secret,
        secretTools.secrets,
        secretTools.shareSecret,
        ...messengers.lookupTools,
        manageSkillsTool(skills),
        pluginTool(plugins, config.dataDir),
        mcpConfig,
        instructions,
      ]

      const coreChatTools: ReadonlyArray<Tool> = [
        ...calendar.tools,
        secretTools.requestSecret,
        secretTools.secrets,
        secretTools.shareStoredSecret,
        ...messengers.chatTools.map(expandSend),
        status,
      ]

      return Toolkit.of({
        tools: Effect.fn('Toolkit.tools')(function* (context) {
          const core = context.scope === 'chat' ? coreChatTools : coreTaskTools
          const dynamic = yield* pluginRuntime.tools(context)
          const external = context.scope === 'task' ? yield* mcpTools : []
          return [...core, ...external, ...dynamic].filter(
            tool =>
              tool.scopes.includes(context.scope) &&
              (tool.available === undefined || tool.available(context)),
          )
        }),
      })
    }),
  )
