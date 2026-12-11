import type { FileSystem } from 'effect'
import type { HttpClient } from 'effect/http'

import type { BackupsService } from '../../backups/Backups.ts'
import type { CalendarService } from '../../calendar/Calendar.ts'
import type { McpPoolService } from '../../mcp/index.ts'
import type { MessengersService } from '../../messengers/Messengers.ts'
import type { SecretsStoreService } from '../../secrets/store.ts'
import type { SealerService } from '../../store/Sealer.ts'
import type { ApiDeps } from './data.ts'

export interface HandlerDeps extends ApiDeps {
  readonly sealer: SealerService
  readonly http: HttpClient.HttpClient
  readonly fs: FileSystem.FileSystem
  readonly calendar: CalendarService
  readonly secrets: SecretsStoreService
  readonly mcpPool: McpPoolService
  readonly messengers: MessengersService
  readonly backups: BackupsService
  readonly dataDir: string
  readonly skillsDir: string
}
