import type { Html } from 'effect/ui/html'

import {
  FileArchiveIcon,
  FileCodeIcon,
  FileTextIcon,
  PaperclipIcon,
  type IconOptions,
} from '~/components/icons'

const imagePattern = /\.(?:jpe?g|png|webp|gif)$/i
const archivePattern = /\.(?:zip|tar|gz|tgz|bz2|xz|7z|rar)$/i
const codePattern = /\.(?:ts|tsx|js|jsx|json|yaml|yml|toml|sql|sh|py|rs|go|css|html|xml)$/i
const docPattern = /\.(?:pdf|md|txt|csv|log|doc|docx|xlsx|pptx)$/i

/** Whether a file's id says that a browser can show it as an image. */
export const isImageFile = (file: { readonly id: string }) => imagePattern.test(file.id)

export const previewUrl = (id: string) => `/api/files/${id}`
export const openUrl = (id: string) => `/api/files/${id}?open=1`
export const downloadUrl = (id: string) => `/api/files/${id}?download=1`

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

/** `PDF`, from the name. */
export function fileKind(name: string): string {
  const dot = name.lastIndexOf('.')
  const end = dot > 0 ? name.slice(dot + 1) : ''
  return end !== '' && end.length <= 5 ? end.toUpperCase() : 'File'
}

export function fileIcon<M>(h: Html.H<M>, name: string, options: IconOptions) {
  if (archivePattern.test(name)) return FileArchiveIcon(h, options)
  if (codePattern.test(name)) return FileCodeIcon(h, options)
  if (docPattern.test(name)) return FileTextIcon(h, options)
  return PaperclipIcon(h, options)
}
