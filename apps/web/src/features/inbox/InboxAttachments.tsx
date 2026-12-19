import { Dialog } from '@base-ui/react/dialog'
import type { WebAttachment } from '@blob-1/contracts'
import { Download, FileArchive, FileCode, FileText, Paperclip, X } from 'lucide-react'
import { useState } from 'react'

const imageIdPattern = /\.(?:jpeg|png|webp|gif)$/
const archivePattern = /\.(?:zip|tar|gz|tgz|bz2|xz|7z|rar)$/i
const codePattern = /\.(?:ts|tsx|js|jsx|json|yaml|yml|toml|sql|sh|py|rs|go|css|html|xml)$/i
const docPattern = /\.(?:pdf|md|txt|csv|log|doc|docx)$/i

const isImageAttachment = (file: WebAttachment) => imageIdPattern.test(file.id)

const previewUrl = (file: WebAttachment) => `/api/files/${file.id}`

const downloadUrl = (file: WebAttachment) =>
  `/api/files/${file.id}?download=1&name=${encodeURIComponent(file.name)}`

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

interface AttachmentIconProps {
  readonly name: string
}

function AttachmentIcon({ name }: AttachmentIconProps) {
  if (archivePattern.test(name))
    return <FileArchive className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
  if (codePattern.test(name))
    return <FileCode className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
  if (docPattern.test(name))
    return <FileText className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
  return <Paperclip className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
}

interface ImageAttachmentCardProps {
  readonly file: WebAttachment
  readonly onPreview: (file: WebAttachment) => void
}

function ImageAttachmentCard({ file, onPreview }: ImageAttachmentCardProps) {
  return (
    <div className="group overflow-hidden rounded-[10px] border border-border bg-card shadow-[var(--shadow-card)]">
      <button
        type="button"
        onClick={() => onPreview(file)}
        aria-label={`Preview ${file.name}`}
        className="block w-full cursor-zoom-in bg-muted/30"
      >
        <img
          src={previewUrl(file)}
          alt={file.name}
          loading="lazy"
          draggable={false}
          className="max-h-60 w-full object-contain"
        />
      </button>
      <div className="flex items-center justify-between gap-2 border-t border-border/70 px-3 py-1.5">
        <span className="truncate text-[12px] font-medium text-foreground">{file.name}</span>
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-[11px] tabular-nums text-muted-foreground">
            {formatBytes(file.size)}
          </span>
          <a
            href={downloadUrl(file)}
            download={file.name}
            aria-label={`Download ${file.name}`}
            className="grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Download className="size-3.5" strokeWidth={1.75} />
          </a>
        </div>
      </div>
    </div>
  )
}

interface FileAttachmentRowProps {
  readonly file: WebAttachment
}

function FileAttachmentRow({ file }: FileAttachmentRowProps) {
  return (
    <a
      href={downloadUrl(file)}
      download={file.name}
      className="group flex items-center gap-2.5 rounded-[8px] border border-border bg-card px-3 py-2 transition-colors hover:border-foreground/20 hover:bg-muted/40"
    >
      <AttachmentIcon name={file.name} />
      <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
        {file.name}
      </span>
      <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
        {formatBytes(file.size)}
      </span>
      <Download
        className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
        strokeWidth={1.75}
      />
    </a>
  )
}

interface AttachmentLightboxProps {
  readonly file: WebAttachment
  readonly onClose: () => void
}

function AttachmentLightbox({ file, onClose }: AttachmentLightboxProps) {
  return (
    <Dialog.Root
      open
      onOpenChange={open => {
        if (!open) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/85" />
        <Dialog.Popup className="fixed inset-0 z-50 flex flex-col items-center justify-center p-6 text-white outline-none">
          <Dialog.Title className="sr-only">{file.name}</Dialog.Title>
          <div className="absolute right-4 top-4 flex items-center gap-2">
            <a
              href={downloadUrl(file)}
              download={file.name}
              aria-label={`Download ${file.name}`}
              className="rounded-full bg-black/50 p-2 text-white transition-colors hover:bg-black/80"
            >
              <Download className="size-4" />
            </a>
            <Dialog.Close
              aria-label="Close attachment preview"
              className="rounded-full bg-black/50 p-2 text-white transition-colors hover:bg-black/80"
            >
              <X className="size-4" />
            </Dialog.Close>
          </div>
          <img
            src={previewUrl(file)}
            alt={file.name}
            className="max-h-[84dvh] max-w-[90vw] rounded-lg object-contain"
          />
          <p className="mt-3 text-xs text-white/80">
            {file.name} · {formatBytes(file.size)}
          </p>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

interface InboxAttachmentsProps {
  readonly files: readonly WebAttachment[]
}

export function InboxAttachments({ files }: InboxAttachmentsProps) {
  const [preview, setPreview] = useState<WebAttachment | null>(null)
  if (!files.length) return null

  const images = files.filter(isImageAttachment)
  const documents = files.filter(file => !isImageAttachment(file))

  return (
    <div className="flex flex-col gap-2.5">
      {images.length > 0 && (
        <div
          className={
            images.length === 1
              ? 'grid grid-cols-1 gap-2.5'
              : 'grid grid-cols-1 gap-2.5 sm:grid-cols-2'
          }
        >
          {images.map(file => (
            <ImageAttachmentCard key={file.id} file={file} onPreview={setPreview} />
          ))}
        </div>
      )}
      {documents.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {documents.map(file => (
            <FileAttachmentRow key={file.id} file={file} />
          ))}
        </div>
      )}
      {preview && <AttachmentLightbox file={preview} onClose={() => setPreview(null)} />}
    </div>
  )
}
