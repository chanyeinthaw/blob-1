import type { Html } from 'effect/ui/html'

import {
  AppWindowIcon,
  FileArchiveIcon,
  FileAudioIcon,
  FileCodeIcon,
  FileIcon,
  FileImageIcon,
  FileJsonIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FileVideoIcon,
  type IconRenderer,
  PresentationIcon,
} from '~/components/icons'
import { cn } from '~/lib/utils'

const imagePattern = /\.(?:jpe?g|png|webp|gif)$/i

/** Whether a file's id says that a browser can show it as an image. */
export const isImageFile = (file: { readonly id: string }) => imagePattern.test(file.id)

export const previewUrl = (id: string) => `/api/files/${id}`
export const downloadUrl = (id: string) => `/api/files/${id}?download=1`

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

const markdownPattern = /\.(?:md|markdown)$/i
const htmlPattern = /\.html?$/i
const textPattern =
  /\.(?:txt|log|csv|tsv|json|jsonl|ya?ml|toml|ini|conf|xml|sql|sh|py|rb|rs|go|c|h|cpp|java|kt|swift|blood|tsx?|jsx?|mjs|s?css|diff|patch|srt|vtt|ics)$/i
const MOST_TEXT = 2 * 1024 * 1024
const MOST_BYTES = 64 * 1024 * 1024

export type FileView = 'image' | 'markdown' | 'text' | 'html' | 'pdf' | 'none'

/** What a file shows as. */
export function fileView(file: {
  readonly id: string
  readonly name: string
  readonly size: number
}): FileView {
  if (isImageFile(file)) return 'image'
  if (file.size > MOST_BYTES) return 'none'
  if (/\.pdf$/i.test(file.name)) return 'pdf'
  if (htmlPattern.test(file.name)) return 'html'
  if (file.size > MOST_TEXT) return 'none'
  if (markdownPattern.test(file.name)) return 'markdown'
  return textPattern.test(file.name) ? 'text' : 'none'
}

/** The icon of a kind of file, its colour, and the tint behind it. `file_look` in the Mac app has the same. */
const LOOKS: ReadonlyArray<readonly [ends: RegExp, icon: IconRenderer, ink: string, tile: string]> =
  [
    [
      /\.(?:jpe?g|png|webp|gif|heic|svg|avif|bmp|tiff)$/i,
      FileImageIcon,
      'text-teal-600 dark:text-teal-400',
      'bg-teal-600/10',
    ],
    [/\.pdf$/i, FileTextIcon, 'text-red-600 dark:text-red-400', 'bg-red-600/10'],
    [
      /\.(?:docx?|odt|rtf|pages)$/i,
      FileTextIcon,
      'text-blue-600 dark:text-blue-400',
      'bg-blue-600/10',
    ],
    [
      /\.(?:xlsx?|csv|tsv|ods|numbers)$/i,
      FileSpreadsheetIcon,
      'text-green-600 dark:text-green-400',
      'bg-green-600/10',
    ],
    [
      /\.(?:pptx?|odp|key)$/i,
      PresentationIcon,
      'text-orange-600 dark:text-orange-400',
      'bg-orange-600/10',
    ],
    [/\.html?$/i, AppWindowIcon, 'text-orange-600 dark:text-orange-400', 'bg-orange-600/10'],
    [
      /\.(?:md|markdown)$/i,
      FileTextIcon,
      'text-indigo-600 dark:text-indigo-400',
      'bg-indigo-600/10',
    ],
    [
      /\.(?:jsonl?|ya?ml|toml|xml|ini|conf|sql)$/i,
      FileJsonIcon,
      'text-yellow-600 dark:text-yellow-400',
      'bg-yellow-600/10',
    ],
    [
      /\.(?:tsx?|jsx?|mjs|s?css|sh|py|rb|rs|go|c|h|cpp|java|kt|swift|blood|diff|patch)$/i,
      FileCodeIcon,
      'text-violet-600 dark:text-violet-400',
      'bg-violet-600/10',
    ],
    [
      /\.(?:zip|tar|gz|tgz|bz2|xz|7z|rar)$/i,
      FileArchiveIcon,
      'text-amber-800 dark:text-amber-500',
      'bg-amber-800/10',
    ],
    [
      /\.(?:mp3|m4a|wav|ogg|flac|aac)$/i,
      FileAudioIcon,
      'text-pink-600 dark:text-pink-400',
      'bg-pink-600/10',
    ],
    [
      /\.(?:mp4|mov|webm|mkv|avi)$/i,
      FileVideoIcon,
      'text-purple-600 dark:text-purple-400',
      'bg-purple-600/10',
    ],
    [/\.(?:txt|log)$/i, FileTextIcon, 'text-muted-foreground', 'bg-secondary'],
  ]

const lookOf = (name: string) =>
  LOOKS.find(([ends]) => ends.test(name)) ??
  ([/$/, FileIcon, 'text-muted-foreground', 'bg-secondary'] as const)

/** The file's icon in the colour of its kind. */
export function fileIcon<M>(h: Html.H<M>, name: string, className: string) {
  const [, icon, ink] = lookOf(name)
  return icon(h, { className: cn('shrink-0', ink, className), strokeWidth: 1.75 })
}

export const fileTint = (name: string) => lookOf(name)[3]
