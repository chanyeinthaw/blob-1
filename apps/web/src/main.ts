import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import './styles.css'

import { Effect, Layer } from 'effect'
import { Router } from 'effect/ui'
import { BrowserHost, BrowserRouter } from 'effect/ui/html'

import {
  App,
  CheckAppSession,
  DisconnectAppApi,
  FetchMainModelStatus,
  FetchUnreadSummary,
} from '~/App'
import { PerformSignOut } from '~/components/layout/Shell'
import {
  DisableS3Backup,
  FetchBackups,
  ListRemoteBackups,
  RekeyDatabase,
  RunBackupNow,
  SaveS3Backup,
  UpdateDashboardPassword,
} from '~/features/backups/BackupsPage'
import {
  FetchSkillDetail,
  FetchSkills,
  ImportGithubSkills,
  PreviewGithubSkills,
  RunSkillAction,
} from '~/features/bots/BotSkillsPage'
import {
  CopyExtensionToken,
  FetchExtensionLogs,
  FetchExtensions,
  FetchStoredSecretsForExtension,
  RegisterExtension,
  RunExtensionAction,
  SaveExtensionSecrets,
} from '~/features/extensions/ExtensionsPage'
import { FetchGeneral, MutateGeneral } from '~/features/general/GeneralPage'
import {
  LoadPushStatus,
  SendTestPush,
  SetPushInactiveTimeout,
  ToggleDesktopNotifications,
} from '~/features/general/NotificationsSection'
import { FetchUsage } from '~/features/general/UsageSection'
import {
  FetchInboxArchive,
  FetchInboxItem,
  FetchInboxOlder,
  FetchInboxOpen,
  MarkAllInboxRead,
  MarkInboxRead,
  ReopenInboxItem,
  SearchInbox,
  SendInboxFollowUp,
} from '~/features/inbox/InboxPage'
import { AddMcpServer, FetchMcp, RunMcpAction } from '~/features/mcp/McpPage'
import {
  AddProvider,
  FetchModelsBundle,
  MutateModels,
  UpdateProviderKey,
} from '~/features/models/ModelsPage'
import {
  FetchScheduleOccurrences,
  FetchSchedules,
  RunScheduleAction,
} from '~/features/schedules/SchedulesPage'
import {
  CopySecretLink,
  FetchSecrets,
  RemoveSecret,
  RequestSecretLink,
  SaveSecret,
} from '~/features/secrets/SecretsPage'
import {
  CopyEncryptionKey,
  LoadAuthState,
  SubmitLogin,
  SubmitSetup,
  SubmitUnlock,
} from '~/features/session/SignInScreen'
import { FetchSettingsApps } from '~/features/settings/SettingsLayout'
import {
  FetchOlderThread,
  FetchThread,
  MarkChatRead,
  SendThreadReply,
} from '~/features/webchat/ThreadPane'
import { FetchOlderWebChat, FetchWebChat, SendWebChat } from '~/features/webchat/WebChatPage'
import { FetchMiniAppPage } from '~/features/workspace/MiniApp'
import { AppServicesLayer } from '~/lib/runtime'
import { AppRoute } from '~/routes'

const AllCommandsLayer = Layer.mergeAll(
  CheckAppSession.layer,
  DisconnectAppApi.layer,
  FetchMainModelStatus.layer,
  FetchUnreadSummary.layer,
  PerformSignOut.layer,
  LoadAuthState.layer,
  SubmitSetup.layer,
  SubmitUnlock.layer,
  SubmitLogin.layer,
  CopyEncryptionKey.layer,
  FetchWebChat.layer,
  FetchOlderWebChat.layer,
  SendWebChat.layer,
  FetchThread.layer,
  FetchOlderThread.layer,
  SendThreadReply.layer,
  MarkChatRead.layer,
  FetchInboxOpen.layer,
  FetchInboxOlder.layer,
  FetchInboxArchive.layer,
  SearchInbox.layer,
  FetchInboxItem.layer,
  MarkInboxRead.layer,
  MarkAllInboxRead.layer,
  ReopenInboxItem.layer,
  SendInboxFollowUp.layer,
  FetchGeneral.layer,
  MutateGeneral.layer,
  LoadPushStatus.layer,
  ToggleDesktopNotifications.layer,
  SendTestPush.layer,
  SetPushInactiveTimeout.layer,
  FetchUsage.layer,
  FetchSecrets.layer,
  SaveSecret.layer,
  RequestSecretLink.layer,
  RemoveSecret.layer,
  CopySecretLink.layer,
  FetchBackups.layer,
  SaveS3Backup.layer,
  RunBackupNow.layer,
  DisableS3Backup.layer,
  ListRemoteBackups.layer,
  RekeyDatabase.layer,
  UpdateDashboardPassword.layer,
  FetchMcp.layer,
  RunMcpAction.layer,
  AddMcpServer.layer,
  FetchSkills.layer,
  RunSkillAction.layer,
  FetchSkillDetail.layer,
  PreviewGithubSkills.layer,
  ImportGithubSkills.layer,
  FetchModelsBundle.layer,
  MutateModels.layer,
  AddProvider.layer,
  UpdateProviderKey.layer,
  FetchExtensions.layer,
  RunExtensionAction.layer,
  RegisterExtension.layer,
  FetchExtensionLogs.layer,
  FetchStoredSecretsForExtension.layer,
  SaveExtensionSecrets.layer,
  CopyExtensionToken.layer,
  FetchSchedules.layer,
  FetchScheduleOccurrences.layer,
  RunScheduleAction.layer,
  FetchSettingsApps.layer,
  FetchMiniAppPage.layer,
)

const BaseLayer = Layer.mergeAll(
  AppServicesLayer,
  BrowserRouter.layer({ routes: AppRoute, scroll: false, focus: false }),
)

const RuntimeLayer = Layer.provideMerge(AllCommandsLayer, BaseLayer)

const root = document.getElementById('root')
if (!root) {
  throw new Error('Root element #root not found')
}

const program = Effect.scoped(
  Effect.gen(function* () {
    const initialProps = yield* Router.props(AppRoute)
    yield* BrowserHost.mountEffect(App, initialProps, root)
    return yield* Effect.never
  }),
).pipe(Effect.provide(RuntimeLayer))

void Effect.runFork(program)
