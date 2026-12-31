import { Api } from '@blob-1/client/api'
import { BotSkill, BotSkillDetail, BotSkillMode, GithubSkillsPreview } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog } from 'effect/ui/kit'

import {
  CheckIcon,
  DownloadIcon,
  FileTextIcon,
  FolderSearchIcon,
  PackageIcon,
  SearchIcon,
  XIcon,
} from '~/components/icons'
import {
  EmptyState,
  FieldError,
  FieldRow,
  Page,
  PageError,
  focusRingClassName,
  rowClassName,
  rowsClassName,
  tableRowHoverClassName,
} from '~/components/layout/Page'
import { lineIcon } from '~/components/Icon'
import { TableSkeleton } from '~/components/layout/Skeleton'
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
import {
  InvalidateQueries,
  SkillDetailQuery,
  SkillsQuery,
  queryErrorMessage,
  queryValue,
} from '~/lib/queries'
import { formatApiError, type DisplayableError } from '~/lib/runtime'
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
  RefreshRequested: {},
  UpdatedSearch: { value: Schema.String },
  ChangedMode: { name: Schema.String, mode: BotSkillMode },
  ToggledAlways: { name: Schema.String, enabled: Schema.Boolean },
  AdoptedSkill: { name: Schema.String },
  RemovedSkill: { name: Schema.String },
  ActionDone: {},
  OpenedDetail: { skill: BotSkill },
  ClosedDetail: {},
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
  ImportSucceeded: {},
})

export class RunSkillAction extends Command.Service<RunSkillAction>()('skills/Action', {
  args: {
    action: Schema.Union([
      Schema.Struct({ kind: Schema.Literal('setMode'), name: Schema.String, mode: BotSkillMode }),
      Schema.Struct({
        kind: Schema.Literal('setAlways'),
        name: Schema.String,
        enabled: Schema.Boolean,
      }),
      Schema.Struct({ kind: Schema.Literal('adopt'), name: Schema.String }),
      Schema.Struct({ kind: Schema.Literal('remove'), name: Schema.String }),
    ]),
  },
  success: SkillsMessage,
  invalidates: () => [SkillsQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ action }) => {
        const write =
          action.kind === 'setMode'
            ? api
                .request('skills.setMode', { name: action.name, mode: action.mode })
                .pipe(Effect.asVoid)
            : action.kind === 'setAlways'
              ? api
                  .request('skills.setAlways', { name: action.name, enabled: action.enabled })
                  .pipe(Effect.asVoid)
              : action.kind === 'adopt'
                ? api.request('skills.adopt', { name: action.name }).pipe(Effect.asVoid)
                : api.request('skills.remove', { name: action.name }).pipe(Effect.asVoid)
        return write.pipe(
          Effect.match({
            onSuccess: () => SkillsMessage.ActionDone(),
            onFailure: () => SkillsMessage.ActionDone(),
          }),
        )
      }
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
    invalidates: () => [SkillsQuery],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return args =>
        api.request('skills.githubImport', args).pipe(
          Effect.match({
            onSuccess: () => SkillsMessage.ImportSucceeded(),
            onFailure: err => SkillsMessage.ImportFailed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export const SkillsPage = Html.component({
  name: 'SkillsPage',
  model: Schema.Struct({
    search: Schema.String,
    busy: Schema.Boolean,
    detailSkill: Schema.NullOr(BotSkill),
    importOpen: Schema.Boolean,
    importUrl: Schema.String,
    importPath: Schema.String,
    importPreview: Schema.NullOr(GithubSkillsPreview),
    importSelected: Schema.Array(Schema.String),
    importBusy: Schema.Boolean,
    importError: Schema.NullOr(Schema.String),
  }),
  message: SkillsMessage,
  queries: {
    skills: {
      query: SkillsQuery,
      args: () => ({}),
    },
    detail: {
      query: SkillDetailQuery,
      args: ({ model }) => (model.detailSkill ? { name: model.detailSkill.name } : undefined),
    },
  },
}).make({
  init: () => ({
    search: '',
    busy: false,
    detailSkill: null,
    importOpen: false,
    importUrl: '',
    importPath: '',
    importPreview: null,
    importSelected: [],
    importBusy: false,
    importError: null,
  }),
  update: {
    RefreshRequested: $ => $.run(InvalidateQueries.make({ keys: ['skills'] }).pipe(Command.asNoop)),
    UpdatedSearch: ($, { value }) => $.evolve({ search: value }),
    ChangedMode: ($, { name, mode }) =>
      $.evolve({ busy: true }).run(
        RunSkillAction.make({ action: { kind: 'setMode', name, mode } }),
      ),
    ToggledAlways: ($, { name, enabled }) =>
      $.evolve({ busy: true }).run(
        RunSkillAction.make({ action: { kind: 'setAlways', name, enabled } }),
      ),
    AdoptedSkill: ($, { name }) =>
      $.evolve({ busy: true }).run(RunSkillAction.make({ action: { kind: 'adopt', name } })),
    RemovedSkill: ($, { name }) =>
      $.evolve({ busy: true }).run(RunSkillAction.make({ action: { kind: 'remove', name } })),
    ActionDone: $ => $.evolve({ busy: false }),
    OpenedDetail: ($, { skill }) =>
      $.model.detailSkill?.name === skill.name
        ? $.run(InvalidateQueries.make({ keys: ['skills'] }).pipe(Command.asNoop))
        : $.evolve({ detailSkill: skill }),
    ClosedDetail: $ => $.evolve({ detailSkill: null }),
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
    ImportSucceeded: $ =>
      $.evolve({
        importOpen: false,
        importBusy: false,
        importPreview: null,
        importSelected: [],
        importError: null,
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

    const skillsResult = h.queries.skills
    const skillsData = queryValue(skillsResult)
    if (skillsData === undefined) {
      if (AsyncResult.isFailure(skillsResult)) {
        return Page(
          h,
          { title: 'Skills', width: 'full' },
          PageError(
            h,
            queryErrorMessage(skillsResult, 'Failed to load skills'),
            SkillsMessage.RefreshRequested(),
          ),
        )
      }
      return Page(h, { title: 'Skills', width: 'full' }, TableSkeleton(h))
    }

    const skills = skillsData.skills
    const needle = model.search.trim().toLowerCase()
    const filtered =
      needle === ''
        ? skills
        : skills.filter(
            skill =>
              skill.name.toLowerCase().includes(needle) ||
              skill.description.toLowerCase().includes(needle),
          )
    // The list knows what changed since the sheet was opened.
    const opened = skills.find(skill => skill.name === model.detailSkill?.name) ?? null
    const detailView = buildSkillDetailView(opened, h.queries.detail)

    return Page(
      h,
      { title: 'Skills', width: 'full', actions: skills.length === 0 ? undefined : actions },
      h.div.class('contents').children(
        skills.length === 0
          ? EmptyState(h, {
              icon: lineIcon('skills'),
              text: 'No skills yet',
              action: h.button
                .attrs({ type: 'button' })
                .class(buttonClass())
                .on('click', SkillsMessage.OpenedImport())
                .children(DownloadIcon(h, { className: 'size-3.5' }), 'Import'),
            })
          : filtered.length === 0
            ? EmptyState(h, { icon: SearchIcon, text: 'No skills match' })
            : h.div.children(
                h.div
                  .class(
                    cn(
                      gridClassName,
                      'h-9 border-border px-4 text-[14px] font-medium text-muted-foreground md:border-b md:px-0 md:text-[12px]',
                    ),
                  )
                  .children(
                    h.span.children('Skill'),
                    h.span.class('text-right').children('Chat'),
                    h.span.class('text-right').children('Task'),
                    h.span,
                  ),
                h.ul
                  .class(rowsClassName)
                  .children(filtered.map(skill => renderSkillRow(h, skill, model.busy))),
              ),
        renderSkillDetailSheet(h, { ...detailView, busy: model.busy }),
        renderGithubImportDialog(h, model),
      ),
    )
  },
})

function buildSkillDetailView(
  detailSkill: BotSkill | null,
  detailResult: AsyncResult.AsyncResult<BotSkillDetail, DisplayableError>,
) {
  return {
    detailSkill,
    detailStatus: AsyncResult.isSuccess(detailResult)
      ? ('ready' as const)
      : AsyncResult.isFailure(detailResult)
        ? ('error' as const)
        : ('loading' as const),
    detailData: AsyncResult.isSuccess(detailResult) ? detailResult.value : null,
    detailError: AsyncResult.isFailure(detailResult)
      ? queryErrorMessage(detailResult, 'Failed to load skill')
      : null,
  }
}

function renderSkillRow(h: Html.H<typeof SkillsMessage.Type>, skill: BotSkill, busy: boolean) {
  const { chat, task } = flagsFromMode(skill.mode)
  const managed = skill.source === 'managed'
  return h.li
    .key(skill.name)
    .class(cn(gridClassName, rowClassName, tableRowHoverClassName))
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
              .class('truncate md:font-mono text-[17px] text-foreground md:text-sm md:font-medium')
              .children(skill.name),
            h.p
              .class('truncate text-[14px] text-muted-foreground md:text-xs')
              .children(skill.description),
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

function renderAlwaysRow(h: Html.H<typeof SkillsMessage.Type>, skill: BotSkill, busy: boolean) {
  return h.div
    .class('flex items-center justify-between gap-3 border-b border-border px-5 py-3')
    .children(
      h.p.class('text-[17px] md:text-[13px] md:font-medium').children('Always apply'),
      Switch(h, {
        key: 'always',
        props: {
          checked: skill.always,
          disabled: busy || skill.mode === 'off',
          ariaLabel: `Always apply ${skill.name}`,
        },
        onEmit: {
          CheckedChanged: ({ checked }) =>
            SkillsMessage.ToggledAlways({ name: skill.name, enabled: checked }),
        },
      }),
    )
}

function renderSkillDetailSheet(
  h: Html.H<typeof SkillsMessage.Type>,
  model: {
    readonly detailSkill: BotSkill | null
    readonly detailStatus: 'idle' | 'loading' | 'ready' | 'error'
    readonly detailData: BotSkillDetail | null
    readonly detailError: string | null
    readonly busy: boolean
  },
) {
  const skill = model.detailSkill
  return Dialog(h, {
    key: 'skill',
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
                      renderAlwaysRow(h, skill, model.busy),
                      h.div.class('min-h-0 flex-1 overflow-y-auto px-5 py-4').children(
                        model.detailStatus === 'loading'
                          ? null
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
                                                'flex items-center gap-2 font-mono text-[14px] text-muted-foreground md:text-xs',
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
    key: 'import',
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
                              .class('ml-2 font-mono text-[14px] text-muted-foreground md:text-xs')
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
                                            .class(
                                              'ml-auto shrink-0 text-[14px] text-muted-foreground md:text-xs',
                                            )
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
                                            .class(
                                              'mt-0.5 truncate text-[14px] text-muted-foreground md:text-xs',
                                            )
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
