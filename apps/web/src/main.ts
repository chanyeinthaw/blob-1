import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import './styles.css'

import { Effect, Layer } from 'effect'
import { Router } from 'effect/ui'
import { BrowserHost, BrowserRouter } from 'effect/ui/html'

import { App, CheckAppSession, DisconnectAppApi } from '~/App'
import { PerformSignOut } from '~/components/layout/Shell'
import {
  DisableS3Backup,
  RekeyDatabase,
  RunBackupNow,
  SaveS3Backup,
  UpdateDashboardPassword,
} from '~/features/backups/BackupsPage'
import {
  ImportGithubSkills,
  PreviewGithubSkills,
  RunSkillAction,
} from '~/features/skills/SkillsPage'
import {
  AskAboutCatchUp,
  FetchCatchUpMessages,
  FetchCatchUpOlder,
  FoldCatchUp,
  MarkCatchUpRead,
  WriteBrief,
} from '~/features/inbox/CatchUpPage'
import { ChangeAttention } from '~/features/attention/AttentionPage'
import { ChangeDiscord, RefreshDiscord } from '~/features/discord/DiscordPage'
import { MutateGeneral } from '~/features/general/GeneralPage'
import {
  SendTestPush,
  SetPushInactiveTimeout,
  ToggleDesktopNotifications,
} from '~/features/general/NotificationsSection'
import {
  FetchInboxOlder,
  MarkAllInboxRead,
  MarkInboxRead,
  MarkInboxSeen,
  ReopenInboxItem,
} from '~/features/inbox/inboxMessages'
import { AddMcpServer, RunMcpAction } from '~/features/mcp/McpPage'
import { AddProvider, MutateModels, UpdateProviderKey } from '~/features/models/modelsMessages'
import { RunScheduleAction } from '~/features/schedules/schedulesMessages'
import {
  CancelSecretLink,
  CopySecretLink,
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
import { FinishChatGpt, StartChatGpt } from '~/features/setup/ChatGptSignIn'
import { ChangeRole, ConnectProvider } from '~/features/setup/SetupPage'
import {
  AddSignedIn,
  ClosePage,
  InstallForSlack,
  StartPairing,
  StartSignIn,
} from '~/features/slack/AddWorkspace'
import { ChangeSignedIn } from '~/features/slack/SignedInWorkspace'
import {
  ChangeSlack,
  CopySlackRequest,
  PrepareSlack,
  RefreshSlack,
} from '~/features/slack/SlackPage'
import { LookUpDiscordLink } from '~/components/ui/DiscordLink'
import { RetryReply } from '~/features/webchat/FailedReply'
import { LoadFavorites, SaveFavorites, SetMainModel } from '~/features/webchat/ModelPicker'
import { DismissMachine, StartMachineCode } from '~/features/machines/ConnectMachine'
import { RemoveMachine } from '~/features/machines/MachinesPage'
import { AnswerBrowser } from '~/features/browser/BrowserCards'
import { ChangeBrowser } from '~/features/browser/BrowserPage'
import { AnswerSecrets, DismissSecret, ShowSecret } from '~/features/webchat/SecretCards'
import { SendMessage } from '~/features/webchat/sendMessage'
import {
  ChangeFile,
  CopyFileLink,
  DescribeFile,
  RenameFile,
  UploadFiles,
} from '~/features/files/FilesPage'
import { SetFileCopying } from '~/features/backups/CopyFilesRow'
import { SetFilesReading } from '~/features/files/ReadFilesRow'
import { SetSharing } from '~/features/general/ShareUsageRow'
import { StopTask } from '~/features/webchat/TasksPanel'
import { DismissCard } from '~/features/webchat/WaitingCards'
import { FetchOlderThread, MarkChatRead } from '~/features/webchat/ThreadPane'
import { FetchFound, FetchLaterWebChat, FetchOlderWebChat } from '~/features/webchat/WebChatPage'
import { ChangeWebhook, CopyWebhookUrl } from '~/features/webhooks/WebhooksPage'
import { handAlertToIphoneApp } from '~/lib/iphoneApp'
import { AppServicesLayer } from '~/lib/runtime'
import { AppRoute } from '~/routes'

const AllCommandsLayer = Layer.mergeAll(
  CheckAppSession.layer,
  DisconnectAppApi.layer,
  PerformSignOut.layer,
  LoadAuthState.layer,
  SubmitSetup.layer,
  SubmitUnlock.layer,
  SubmitLogin.layer,
  CopyEncryptionKey.layer,
  FetchOlderWebChat.layer,
  FetchFound.layer,
  FetchLaterWebChat.layer,
  RetryReply.layer,
  LookUpDiscordLink.layer,
  LoadFavorites.layer,
  SaveFavorites.layer,
  SetMainModel.layer,
  StopTask.layer,
  DismissCard.layer,
  AnswerSecrets.layer,
  DismissSecret.layer,
  ShowSecret.layer,
  AnswerBrowser.layer,
  DismissMachine.layer,
  RemoveMachine.layer,
  StartMachineCode.layer,
  ChangeBrowser.layer,
  SendMessage.layer,
  UploadFiles.layer,
  ChangeFile.layer,
  DescribeFile.layer,
  RenameFile.layer,
  CopyFileLink.layer,
  SetFileCopying.layer,
  SetFilesReading.layer,
  SetSharing.layer,
  FetchOlderThread.layer,
  MarkChatRead.layer,
  FetchInboxOlder.layer,
  AskAboutCatchUp.layer,
  FetchCatchUpMessages.layer,
  FetchCatchUpOlder.layer,
  FoldCatchUp.layer,
  MarkCatchUpRead.layer,
  WriteBrief.layer,
  MarkInboxRead.layer,
  MarkInboxSeen.layer,
  MarkAllInboxRead.layer,
  ReopenInboxItem.layer,
  MutateGeneral.layer,
  ToggleDesktopNotifications.layer,
  SendTestPush.layer,
  SetPushInactiveTimeout.layer,
  SaveSecret.layer,
  RequestSecretLink.layer,
  RemoveSecret.layer,
  CancelSecretLink.layer,
  CopySecretLink.layer,
  SaveS3Backup.layer,
  RunBackupNow.layer,
  DisableS3Backup.layer,
  RekeyDatabase.layer,
  UpdateDashboardPassword.layer,
  RunMcpAction.layer,
  AddMcpServer.layer,
  RunSkillAction.layer,
  PreviewGithubSkills.layer,
  ImportGithubSkills.layer,
  MutateModels.layer,
  StartChatGpt.layer,
  FinishChatGpt.layer,
  ConnectProvider.layer,
  ChangeRole.layer,
  AddProvider.layer,
  UpdateProviderKey.layer,
  ChangeAttention.layer,
  ChangeDiscord.layer,
  RefreshDiscord.layer,
  ChangeSlack.layer,
  RefreshSlack.layer,
  PrepareSlack.layer,
  CopySlackRequest.layer,
  AddSignedIn.layer,
  ClosePage.layer,
  InstallForSlack.layer,
  StartPairing.layer,
  StartSignIn.layer,
  ChangeSignedIn.layer,
  ChangeWebhook.layer,
  CopyWebhookUrl.layer,
  RunScheduleAction.layer,
)

const BaseLayer = Layer.mergeAll(
  AppServicesLayer,
  BrowserRouter.layer({ routes: AppRoute, scroll: false, focus: false }),
)

const RuntimeLayer = Layer.provideMerge(AllCommandsLayer, BaseLayer)

handAlertToIphoneApp()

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
