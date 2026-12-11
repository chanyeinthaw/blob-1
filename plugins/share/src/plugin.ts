import { Effect } from 'effect'

import { Share, SHARE_TOOL_DESCRIPTION, ShareToolInput } from './lib/share.ts'

const program = Effect.gen(function* () {
  const share = yield* Share

  yield* Agent.Tools.register({
    name: 'share',
    description: SHARE_TOOL_DESCRIPTION,
    scope: ['task'],
    input: ShareToolInput,
    run: share.runTool,
  })

  yield* Agent.Log.info('share plugin registered')
})

export const main = program.pipe(Effect.provide(Share.layer))
