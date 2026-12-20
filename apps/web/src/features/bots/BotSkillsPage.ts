import { Api } from '@blob-1/client/api'
import {
  BotSkill,
  BotSkillDetail,
  BotSkillMode,
  GithubSkillsPreview,
  SkillsPayload,
} from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog, Toaster } from 'effect/ui/kit'

import {
  CheckIcon,
  DownloadIcon,
  FileTextIcon,
  FolderSearchIcon,
  PackageIcon,
  XIcon,
} from '~/components/icons'
import {
  EmptyLine,
  FieldError,
  FieldRow,
  Page,
  PageError,
  focusRingClassName,
  tableRowHoverClassName,
} from '~/components/layout/Page'
import { ToolbarSearch } from '~/components/layout/PanelToolbar'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { MarkdownView } from '~/components/ui/Markdown'
import { Switch } from '~/components/ui/Switch'
import { TipButton } from '~/components/ui/TipButton'
import {
  buttonClass,
  dialogBackdropClass,
  dialogFooterClass,
  dialogHeaderClass,
  dialogPopupClass,
  dialogTitleClass,
  dialogViewportClass,
  inputClass,
  sheetPopupClass,
} from '~/components/ui/styles'
import { changeSubscription, formatApiError, notifyError, notifySuccess } from '~/lib/runtime'
import { cn } from '~/lib/utils'

const gridClassName = 'grid grid-cols-[minmax(0,1fr)_56px_56px_56px] items-center gap-x-2'

function flagsFromMode(mode: BotSkillMode) {
  return {
    chat: mode === 'both' || mode === 'chat',
    task: mode === 'both' || mode === 'task',
  }
}

function modeFromFlags(chat: boolean, task: boolean): BotSkillMode {
  if (chat && task) return 'both'
  if (chat) return 'chat'
  if (task) return 'task'
  return 'off'
}

const filesLabel = (count: number): string => `${count} ${count === 1 ? 'file' : 'files'}`

function splitGithubUrl(raw: string) {
  const match =
    /^(https?:\/\/(?:www\.)?github\.com\/[^/\s]+\/[^/\s]+\/(?:tree|blob)\/[^/\s]+)\/(.+)$/.exec(
      raw.trim(),
    )
  if (match === null) return null
  const [, url = '', rest = ''] = match
  const path = rest.replace(/\/+$/, '').replace(/(^|\/)SKILL\.md$/, '')
  return path === '' ? null : { url: url.replace('/blob/', '/tree/'), path }
}

const SkillsMessage = UiSchema.TaggedEnum({
  Loaded: { payload: SkillsPayload },
  LoadFailed: { error: Schema.String },
  RefreshRequested: {},
  UpdatedSearch: { value: Schema.String },
  ChangedMode: { name: Schema.String, mode: BotSkillMode },
  AdoptedSkill: { name: Schema.String },
  RemovedSkill: { name: Schema.String },
  ActionDone: { payload: Schema.NullOr(SkillsPayload) },
  OpenedDetail: { skill: BotSkill },
  ClosedDetail: {},
  LoadedDetail: { name: Schema.String, detail: BotSkillDetail },
  DetailFailed: { name: Schema.String, error: Schema.String },
  OpenedImport: {},
  ClosedImport: {},
  UpdatedImportUrl: { value: Schema.String },
  UpdatedImportPath: { value: Schema.String },
  SubmittedPreview: {},
  LoadedPreview: { preview: GithubSkillsPreview },
  ImportFailed: { error: Schema.String },
  ToggledImportFolder: { folder: Schema.String },
  ToggledAllFolders: {},
  ClickedBackToUrl: {},
  ClickedRunImport: {},
  ImportSucceeded: { payload: SkillsPayload },
})

export class FetchSkills extends Command.Service<FetchSkills>()('skills/Fetch', {
  success: SkillsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () =>
        api.request('skills.list', {}).pipe(
          Effect.match({
            onSuccess: payload => SkillsMessage.Loaded({ payload }),
            onFailure: err => SkillsMessage.LoadFailed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class RunSkillAction extends Command.Service<RunSkillAction>()('skills/Action', {
  args: {
    action: Schema.Union([
      Schema.Struct({ kind: Schema.Literal('setMode'), name: Schema.String, mode: BotSkillMode }),
      Schema.Struct({ kind: Schema.Literal('adopt'), name: Schema.String }),
      Schema.Struct({ kind: Schema.Literal('remove'), name: Schema.String }),
    ]),
  },
  success: SkillsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const toaster = yield* Toaster
      return ({ action }) => {
        const write =
          action.kind === 'setMode'
            ? api
                .request('skills.setMode', { name: action.name, mode: action.mode })
                .pipe(Effect.asVoid)
            : action.kind === 'adopt'
              ? api.request('skills.adopt', { name: action.name }).pipe(
                  Effect.tap(() => notifySuccess(toaster, `Adopted ${action.name}`)),
                  Effect.asVoid,
                )
              : api.request('skills.remove', { name: action.name }).pipe(Effect.asVoid)
        return write.pipe(
          Effect.andThen(() => api.request('skills.list', {})),
          Effect.matchEffect({
            onSuccess: payload => Effect.succeed(SkillsMessage.ActionDone({ payload })),
            onFailure: err =>
              notifyError(toaster, formatApiError(err)).pipe(
                Effect.as(SkillsMessage.ActionDone({ payload: null })),
              ),
          }),
        )
      }
    }),
  )
}

export class FetchSkillDetail extends Command.Service<FetchSkillDetail>()('skills/Read', {
  args: { name: Schema.String },
  success: SkillsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ name }) =>
        api.request('skills.read', { name }).pipe(
          Effect.match({
            onSuccess: detail => SkillsMessage.LoadedDetail({ name, detail }),
            onFailure: err => SkillsMessage.DetailFailed({ name, error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class PreviewGithubSkills extends Command.Service<PreviewGithubSkills>()(
  'skills/GithubPreview',
  {
    args: { url: Schema.String, path: Schema.String },
    success: SkillsMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return args =>
        api.request('skills.githubPreview', args).pipe(
          Effect.match({
            onSuccess: preview => SkillsMessage.LoadedPreview({ preview }),
            onFailure: err => SkillsMessage.ImportFailed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class ImportGithubSkills extends Command.Service<ImportGithubSkills>()(
  'skills/GithubImport',
  {
    args: {
      repo: Schema.String,
      commit: Schema.String,
      folders: Schema.Array(Schema.String),
    },
    success: SkillsMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const toaster = yield* Toaster
      return args =>
        api.request('skills.githubImport', args).pipe(
          Effect.tap(res => notifySuccess(toaster, `Imported ${res.imported.length} skill(s)`)),
          Effect.andThen(() => api.request('skills.list', {})),
          Effect.match({
            onSuccess: payload => SkillsMessage.ImportSucceeded({ payload }),
            onFailure: err => SkillsMessage.ImportFailed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export const SkillsPage = Html.component({
  name: 'SkillsPage',
  model: Schema.Struct({
    status: Schema.Literals(['loading', 'ready', 'error']),
    loadError: Schema.NullOr(Schema.String),
    skills: Schema.Array(BotSkill),
    search: Schema.String,
    busy: Schema.Boolean,
    detailSkill: Schema.NullOr(BotSkill),
    detailStatus: Schema.Literals(['idle', 'loading', 'ready', 'error']),
    detailData: Schema.NullOr(BotSkillDetail),
    detailError: Schema.NullOr(Schema.String),
    importOpen: Schema.Boolean,
    importUrl: Schema.String,
    importPath: Schema.String,
    importPreview: Schema.NullOr(GithubSkillsPreview),
    importSelected: Schema.Array(Schema.String),
    importBusy: Schema.Boolean,
    importError: Schema.NullOr(Schema.String),
  }),
  message: SkillsMessage,
}).make({
  init: $ =>
    $.set({
      status: 'loading',
      loadError: null,
      skills: [],
      search: '',
      busy: false,
      detailSkill: null,
      detailStatus: 'idle',
      detailData: null,
      detailError: null,
      importOpen: false,
      importUrl: '',
      importPath: '',
      importPreview: null,
      importSelected: [],
      importBusy: false,
      importError: null,
    }).run(FetchSkills.make()),
  subscriptions: () => [changeSubscription('skills', SkillsMessage.RefreshRequested())],
  update: {
    Loaded: ($, { payload }) =>
      $.evolve({ status: 'ready', loadError: null, skills: payload.skills }),
    LoadFailed: ($, { error }) =>
      $.model.status === 'ready' ? $.model : $.evolve({ status: 'error', loadError: error }),
    RefreshRequested: $ => $.run(FetchSkills.make()),
    UpdatedSearch: ($, { value }) => $.evolve({ search: value }),
    ChangedMode: ($, { name, mode }) =>
      $.evolve({ busy: true }).run(
        RunSkillAction.make({ action: { kind: 'setMode', name, mode } }),
      ),
    AdoptedSkill: ($, { name }) =>
      $.evolve({ busy: true }).run(RunSkillAction.make({ action: { kind: 'adopt', name } })),
    RemovedSkill: ($, { name }) =>
      $.evolve({ busy: true }).run(RunSkillAction.make({ action: { kind: 'remove', name } })),
    ActionDone: ($, { payload }) =>
      payload === null
        ? $.evolve({ busy: false })
        : $.evolve({ busy: false, skills: payload.skills }),
    OpenedDetail: ($, { skill }) =>
      $.evolve({
        detailSkill: skill,
        detailStatus: 'loading',
        detailData: null,
        detailError: null,
      }).run(FetchSkillDetail.make({ name: skill.name })),
    ClosedDetail: $ =>
      $.evolve({ detailSkill: null, detailStatus: 'idle', detailData: null, detailError: null }),
    LoadedDetail: ($, { name, detail }) =>
      $.model.detailSkill?.name === name
        ? $.evolve({ detailStatus: 'ready', detailData: detail, detailError: null })
        : $.model,
    DetailFailed: ($, { name, error }) =>
      $.model.detailSkill?.name === name
        ? $.evolve({ detailStatus: 'error', detailError: error })
        : $.model,
    OpenedImport: $ =>
      $.evolve({
        importOpen: true,
        importUrl: '',
        importPath: '',
        importPreview: null,
        importSelected: [],
        importBusy: false,
        importError: null,
      }),
    ClosedImport: $ => $.evolve({ importOpen: false, importError: null }),
    UpdatedImportUrl: ($, { value }) => {
      const split = splitGithubUrl(value)
      return $.evolve({
        importUrl: split?.url ?? value,
        importPath: split !== null ? split.path : $.model.importPath,
        importError: null,
      })
    },
    UpdatedImportPath: ($, { value }) => $.evolve({ importPath: value, importError: null }),
    SubmittedPreview: $ => {
      if (!$.model.importUrl.trim() || $.model.importBusy) return $.model
      return $.evolve({ importBusy: true, importError: null }).run(
        PreviewGithubSkills.make({
          url: $.model.importUrl.trim(),
          path: $.model.importPath.trim(),
        }),
      )
    },
    LoadedPreview: ($, { preview }) =>
      $.evolve({
        importBusy: false,
        importPreview: preview,
        importSelected: preview.skills.map(s => s.folder),
        importError: null,
      }),
    ImportFailed: ($, { error }) => $.evolve({ importBusy: false, importError: error }),
    ToggledImportFolder: ($, { folder }) =>
      $.evolve({
        importError: null,
        importSelected: current =>
          current.includes(folder) ? current.filter(f => f !== folder) : [...current, folder],
      }),
    ToggledAllFolders: $ => {
      const all = $.model.importPreview?.skills.map(s => s.folder) ?? []
      const allSelected = all.length > 0 && all.every(f => $.model.importSelected.includes(f))
      return $.evolve({ importError: null, importSelected: allSelected ? [] : all })
    },
    ClickedBackToUrl: $ => $.evolve({ importPreview: null, importError: null }),
    ClickedRunImport: $ => {
      const preview = $.model.importPreview
      if (!preview || $.model.importSelected.length === 0 || $.model.importBusy) return $.model
      const folders = preview.skills
        .filter(s => $.model.importSelected.includes(s.folder))
        .map(s => s.folder)
      return $.evolve({ importBusy: true, importError: null }).run(
        ImportGithubSkills.make({ repo: preview.repo, commit: preview.commit, folders }),
      )
    },
    ImportSucceeded: ($, { payload }) =>
      $.evolve({
        importOpen: false,
        importBusy: false,
        importPreview: null,
        importSelected: [],
        importError: null,
        skills: payload.skills,
      }),
  },
  view: (h, model) => {
    const actions = h.div.class('contents').children(
      ToolbarSearch(h, {
        key: 'skills-search',
        props: { label: 'Search skills', value: model.search },
        onEmit: { Changed: ({ value }) => SkillsMessage.UpdatedSearch({ value }) },
      }),
      h.button
        .attrs({ type: 'button', 'aria-label': 'Import skills' })
        .class(buttonClass({ variant: 'ghost', size: 'sm', className: 'px-2' }))
        .on('click', SkillsMessage.OpenedImport())
        .children(
          DownloadIcon(h, { className: 'size-3.5' }),
          h.span.class('hidden @xs/bar:inline').children('Import'),
        ),
    )

    if (model.status === 'loading') {
      return Page(h, { title: 'Skills', width: 'full' }, EmptyLine(h, 'Loading…'))
    }
    if (model.status === 'error') {
      return Page(
        h,
        { title: 'Skills', width: 'full' },
        PageError(h, model.loadError ?? 'Failed to load skills', SkillsMessage.RefreshRequested()),
      )
    }

    const needle = model.search.trim().toLowerCase()
    const filtered =
      needle === ''
        ? model.skills
        : model.skills.filter(
            skill =>
              skill.name.toLowerCase().includes(needle) ||
              skill.description.toLowerCase().includes(needle),
          )

    return Page(
      h,
      { title: 'Skills', width: 'full', actions },
      h.div
        .class('contents')
        .children(
          model.skills.length === 0
            ? EmptyLine(h, 'No skills found.')
            : filtered.length === 0
              ? EmptyLine(h, 'No skills match.')
              : h.div.children(
                  h.div
                    .class(
                      cn(
                        gridClassName,
                        'h-9 border-b border-border text-[12px] font-medium text-muted-foreground',
                      ),
                    )
                    .children(
                      h.span.children('Skill'),
                      h.span.class('text-right').children('Chat'),
                      h.span.class('text-right').children('Task'),
                      h.span,
                    ),
                  h.ul
                    .class('flex flex-col divide-y')
                    .children(filtered.map(skill => renderSkillRow(h, skill, model.busy))),
                ),
          renderSkillDetailSheet(h, model),
          renderGithubImportDialog(h, model),
        ),
    )
  },
})

function renderSkillRow(h: Html.H<typeof SkillsMessage.Type>, skill: BotSkill, busy: boolean) {
  const { chat, task } = flagsFromMode(skill.mode)
  const managed = skill.source === 'managed'
  return h.li
    .key(skill.name)
    .class(cn(gridClassName, '-mx-2 min-h-11 rounded-[6px] px-2 py-1.5', tableRowHoverClassName))
    .children(
      h.div.class('flex min-w-0 items-center gap-2.5').children(
        h.span
          .attrs({
            'aria-label': managed
              ? 'Managed skill (stored in DB)'
              : 'Detected skill (in workspace)',
          })
          .class('flex size-5 shrink-0 items-center justify-center text-muted-foreground')
          .children(
            managed
              ? PackageIcon(h, { className: 'size-3.5 text-foreground' })
              : FolderSearchIcon(h, { className: 'size-3.5' }),
          ),
        h.button
          .attrs({ type: 'button', 'aria-label': `View ${skill.name}` })
          .class(cn('min-w-0 flex-1 cursor-pointer rounded-md text-left', focusRingClassName))
          .on('click', SkillsMessage.OpenedDetail({ skill }))
          .children(
            h.p
              .class('truncate font-mono text-sm font-medium text-foreground')
              .children(skill.name),
            h.p.class('truncate text-xs text-muted-foreground').children(skill.description),
          ),
      ),
      h.div.class('flex justify-end').children(
        Switch(h, {
          key: `sk-chat-${skill.name}`,
          props: { checked: chat, disabled: busy, ariaLabel: `Chat mode for ${skill.name}` },
          onEmit: {
            CheckedChanged: ({ checked }) =>
              SkillsMessage.ChangedMode({ name: skill.name, mode: modeFromFlags(checked, task) }),
          },
        }),
      ),
      h.div.class('flex justify-end').children(
        Switch(h, {
          key: `sk-task-${skill.name}`,
          props: { checked: task, disabled: busy, ariaLabel: `Task mode for ${skill.name}` },
          onEmit: {
            CheckedChanged: ({ checked }) =>
              SkillsMessage.ChangedMode({ name: skill.name, mode: modeFromFlags(chat, checked) }),
          },
        }),
      ),
      h.div.class('flex items-center justify-end gap-0.5').children(
        managed
          ? ConfirmDialog(h, {
              key: `sk-rm-${skill.name}`,
              props: {
                title: `Remove ${skill.name}?`,
                detail: 'Deletes this managed skill from the database.',
                confirmLabel: 'Remove',
                triggerAriaLabel: `Remove ${skill.name}`,
                triggerVariant: 'ghost',
                triggerSize: 'icon-xs',
                icon: 'trash-2',
                tooltip: 'Remove skill',
                disabled: busy,
                triggerClassName:
                  'text-muted-foreground hover:bg-destructive/10 hover:text-destructive',
              },
              onEmit: { Confirmed: () => SkillsMessage.RemovedSkill({ name: skill.name }) },
            })
          : TipButton(h, {
              key: `sk-adopt-${skill.name}`,
              props: {
                tip: 'Adopt into managed DB',
                ariaLabel: `Adopt ${skill.name}`,
                icon: 'package-plus',
                variant: 'ghost',
                size: 'icon-xs',
                disabled: busy,
              },
              onEmit: { Clicked: () => SkillsMessage.AdoptedSkill({ name: skill.name }) },
            }),
      ),
    )
}

function renderSkillDetailSheet(
  h: Html.H<typeof SkillsMessage.Type>,
  model: {
    readonly detailSkill: BotSkill | null
    readonly detailStatus: 'idle' | 'loading' | 'ready' | 'error'
    readonly detailData: BotSkillDetail | null
    readonly detailError: string | null
  },
) {
  const skill = model.detailSkill
  return Dialog(h, {
    props: { open: skill !== null },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => SkillsMessage.ClosedDetail(),
      Settled: () => undefined,
    },
    view: dialog =>
      dialog.portal(h.div)?.children(
        dialog.backdrop(h.div)?.class(dialogBackdropClass) ?? null,
        dialog
          .viewport(h.div)
          .class(dialogViewportClass)
          .children(
            dialog
              .popup(h.div)
              .class(`${sheetPopupClass} max-w-[34rem] p-0`)
              .children(
                skill !== null
                  ? h.div.class('flex min-h-0 flex-1 flex-col').children(
                      h.div
                        .class(
                          'relative flex flex-col gap-1 border-b border-border px-5 py-4 pr-12',
                        )
                        .children(
                          dialog
                            .title(h.h2)
                            .class('flex items-center gap-2 font-mono text-base font-medium')
                            .children(
                              skill.source === 'managed'
                                ? PackageIcon(h, { className: 'size-4 shrink-0 text-foreground' })
                                : FolderSearchIcon(h, {
                                    className: 'size-4 shrink-0 text-muted-foreground',
                                  }),
                              h.span.class('truncate').children(skill.name),
                            ),
                          dialog
                            .description(h.p)
                            .class('text-sm text-muted-foreground')
                            .children(skill.description),
                          dialog
                            .close(h.button.attrs({ type: 'button', 'aria-label': 'Close' }))
                            .class(
                              buttonClass({
                                variant: 'ghost',
                                size: 'icon-sm',
                                className: 'absolute top-3 right-3',
                              }),
                            )
                            .children(XIcon(h, { className: 'size-4' })),
                        ),
                      h.div.class('min-h-0 flex-1 overflow-y-auto px-5 py-4').children(
                        model.detailStatus === 'loading'
                          ? EmptyLine(h, 'Loading…')
                          : model.detailStatus === 'error'
                            ? PageError(
                                h,
                                model.detailError ?? 'Failed to load skill',
                                SkillsMessage.OpenedDetail({ skill }),
                              )
                            : model.detailData !== null
                              ? h.div.class('space-y-5').children(
                                  model.detailData.files.length > 0
                                    ? h.div.children(
                                        h.p
                                          .class(
                                            'mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase',
                                          )
                                          .children('Bundled files'),
                                        h.ul.class('space-y-1').children(
                                          model.detailData.files.map(file =>
                                            h.li
                                              .key(file)
                                              .class(
                                                'flex items-center gap-2 font-mono text-xs text-muted-foreground',
                                              )
                                              .children(
                                                FileTextIcon(h, { className: 'size-3.5 shrink-0' }),
                                                h.span.class('truncate').children(file),
                                              ),
                                          ),
                                        ),
                                      )
                                    : null,
                                  MarkdownView(h, model.detailData.content, 'text-sm'),
                                )
                              : null,
                      ),
                    )
                  : null,
              ),
          ),
      ) ?? h.text(''),
  })
}

function renderGithubUrlStep(
  h: Html.H<typeof SkillsMessage.Type>,
  model: {
    readonly importUrl: string
    readonly importPath: string
    readonly importBusy: boolean
    readonly importError: string | null
  },
) {
  return h.form
    .attrs({ novalidate: '' })
    .class('space-y-2')
    .on('submit', SkillsMessage.SubmittedPreview())
    .children(
      FieldRow(
        h,
        { id: 'gh-url', label: 'GitHub URL' },
        h.input
          .attrs({
            id: 'gh-url',
            placeholder: 'https://github.com/owner/repo',
          })
          .value(model.importUrl)
          .disabled(model.importBusy)
          .class(inputClass('font-mono'))
          .on('input', ({ value }) => SkillsMessage.UpdatedImportUrl({ value })),
      ),
      FieldRow(
        h,
        { id: 'gh-path', label: 'Path' },
        h.input
          .attrs({ id: 'gh-path', placeholder: 'skills' })
          .value(model.importPath)
          .disabled(model.importBusy)
          .class(inputClass('font-mono'))
          .on('input', ({ value }) => SkillsMessage.UpdatedImportPath({ value })),
      ),
      model.importError ? FieldError(h, model.importError) : null,
      h.div.class(`${dialogFooterClass} pt-2`).children(
        h.button
          .attrs({ type: 'button' })
          .disabled(model.importBusy)
          .class(buttonClass({ variant: 'ghost' }))
          .on('click', SkillsMessage.ClosedImport())
          .children('Cancel'),
        h.button
          .attrs({ type: 'submit' })
          .disabled(model.importBusy || !model.importUrl.trim())
          .class(buttonClass())
          .children(model.importBusy ? 'Finding…' : 'Find skills'),
      ),
    )
}

function renderGithubImportDialog(
  h: Html.H<typeof SkillsMessage.Type>,
  model: {
    readonly importOpen: boolean
    readonly importUrl: string
    readonly importPath: string
    readonly importPreview: GithubSkillsPreview | null
    readonly importSelected: ReadonlyArray<string>
    readonly importBusy: boolean
    readonly importError: string | null
  },
) {
  const preview = model.importPreview
  const allFolders = preview ? preview.skills.map(s => s.folder) : []
  const allSelected =
    allFolders.length > 0 && allFolders.every(f => model.importSelected.includes(f))

  return Dialog(h, {
    props: { open: model.importOpen },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => SkillsMessage.ClosedImport(),
      Settled: () => undefined,
    },
    view: dialog =>
      dialog.portal(h.div)?.children(
        dialog.backdrop(h.div)?.class(dialogBackdropClass) ?? null,
        dialog
          .viewport(h.div)
          .class(dialogViewportClass)
          .children(
            dialog
              .popup(h.div)
              .class(
                `${dialogPopupClass} max-h-[calc(100dvh-4rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-xl`,
              )
              .children(
                h.div
                  .class(
                    `${dialogHeaderClass} sticky -top-4 z-10 -mx-4 -mt-4 bg-popover px-4 pt-4 pb-1`,
                  )
                  .children(dialog.title(h.h2).class(dialogTitleClass).children('Import skills')),
                preview === null
                  ? renderGithubUrlStep(h, model)
                  : h.div.class('space-y-3').children(
                      h.div.class('flex items-center justify-between gap-3').children(
                        h.p
                          .class('min-w-0 truncate text-sm')
                          .children(
                            h.span.class('font-medium').children(preview.repo),
                            h.span
                              .class('ml-2 font-mono text-xs text-muted-foreground')
                              .children(preview.commit.slice(0, 7)),
                          ),
                        h.button
                          .attrs({ type: 'button' })
                          .disabled(model.importBusy || allFolders.length === 0)
                          .class(buttonClass({ variant: 'ghost', size: 'xs' }))
                          .on('click', SkillsMessage.ToggledAllFolders())
                          .children(allSelected ? 'Select none' : 'Select all'),
                      ),
                      h.ul
                        .class('-mx-4 divide-y divide-border/60 border-t border-border/60')
                        .children(
                          preview.skills.map(skill => {
                            const isChecked = model.importSelected.includes(skill.folder)
                            return h.li.key(skill.folder).children(
                              h.button
                                .attrs({ type: 'button' })
                                .disabled(model.importBusy)
                                .class(
                                  cn(
                                    'flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors',
                                    model.importBusy
                                      ? 'cursor-not-allowed opacity-60'
                                      : 'cursor-pointer hover:bg-accent/60',
                                  ),
                                )
                                .on(
                                  'click',
                                  SkillsMessage.ToggledImportFolder({ folder: skill.folder }),
                                )
                                .children(
                                  h.div
                                    .class('min-w-0 flex-1')
                                    .children(
                                      h.div
                                        .class('flex min-w-0 items-center gap-2')
                                        .children(
                                          h.span
                                            .class('min-w-0 truncate font-mono text-sm font-medium')
                                            .children(skill.name),
                                          h.span
                                            .class('ml-auto shrink-0 text-xs text-muted-foreground')
                                            .children(
                                              `${
                                                skill.conflict === null
                                                  ? ''
                                                  : skill.conflict === 'detected'
                                                    ? 'Hides detected · '
                                                    : 'Replaces managed · '
                                              }${filesLabel(skill.files)}`,
                                            ),
                                        ),
                                      skill.description !== ''
                                        ? h.p
                                            .class('mt-0.5 truncate text-xs text-muted-foreground')
                                            .children(skill.description)
                                        : null,
                                    ),
                                  h.span
                                    .class(
                                      cn(
                                        'grid size-5 shrink-0 place-items-center rounded-full border transition-colors',
                                        isChecked
                                          ? 'border-foreground bg-foreground text-background'
                                          : 'border-border text-transparent',
                                      ),
                                    )
                                    .children(CheckIcon(h, { className: 'size-3' })),
                                ),
                            )
                          }),
                        ),
                      model.importError ? FieldError(h, model.importError) : null,
                      h.div.class(`${dialogFooterClass} sticky -bottom-4 z-10 bg-popover`).children(
                        h.button
                          .attrs({ type: 'button' })
                          .disabled(model.importBusy)
                          .class(buttonClass({ variant: 'ghost' }))
                          .on('click', SkillsMessage.ClickedBackToUrl())
                          .children('Back'),
                        h.button
                          .attrs({ type: 'button' })
                          .disabled(model.importBusy || model.importSelected.length === 0)
                          .class(buttonClass())
                          .on('click', SkillsMessage.ClickedRunImport())
                          .children(
                            model.importBusy
                              ? 'Importing…'
                              : `Import ${model.importSelected.length}`,
                          ),
                      ),
                    ),
              ),
          ),
      ) ?? h.text(''),
  })
}
