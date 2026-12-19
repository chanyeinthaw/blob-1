import { maxChatImages } from '@blob-1/contracts'
import { Dialog } from '@base-ui/react/dialog'
import { ChevronLeft, ChevronRight, ImagePlus, X } from 'lucide-react'
import {
  useLayoutEffect,
  useCallback,
  useRef,
  useState,
  type DragEvent,
  type ClipboardEvent,
} from 'react'
import { toast } from 'sonner'
import { Button } from '~/components/ui/button'

const fileKey = (file: File) => [file.name, file.size, file.lastModified].join(':')
const formats = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
export function useChatImages() {
  const [files, setFiles] = useState<readonly File[]>([])
  const [dragging, setDragging] = useState(false)
  function add(list: FileList) {
    const accepted = Array.from(list).filter(file => formats.includes(file.type))
    if (accepted.length !== list.length) toast.error('Choose PNG, JPEG, GIF or WebP images.')
    const next = new Map([...files, ...accepted].map(file => [fileKey(file), file]))
    if (next.size > maxChatImages)
      return toast.error('Attach up to ' + maxChatImages + ' images per message.')
    setFiles([...next.values()])
  }
  const handlers = {
    onPaste(event: ClipboardEvent) {
      if (!event.clipboardData.files.length) return
      event.preventDefault()
      add(event.clipboardData.files)
    },
    onDragOver(event: DragEvent) {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
      setDragging(true)
    },
    onDragLeave(event: DragEvent) {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
        return
      setDragging(false)
    },
    onDrop(event: DragEvent) {
      event.preventDefault()
      setDragging(false)
      if (event.dataTransfer.files.length) add(event.dataTransfer.files)
    },
  }
  return {
    files,
    add,
    handlers,
    dragging,
    remove: (index: number) => setFiles(prev => prev.filter((_, i) => i !== index)),
    sent: (submitted: readonly File[]) =>
      setFiles(prev => prev.filter(file => !submitted.includes(file))),
  }
}
export type ChatImages = ReturnType<typeof useChatImages>
interface PickerProps {
  readonly add: ChatImages['add']
}
export function ImagePicker({ add }: PickerProps) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        hidden
        ref={input}
        type="file"
        multiple
        accept={formats.join(',')}
        onChange={e => {
          if (e.target.files) add(e.target.files)
          e.target.value = ''
        }}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Attach images"
        className="size-11 shrink-0 rounded-full text-muted-foreground md:size-7 md:rounded-[7px]"
        onClick={() => input.current?.click()}
      >
        <ImagePlus />
      </Button>
    </>
  )
}
type ImageSource = File | string
interface PictureProps {
  readonly item: ImageSource
  readonly className: string
}
function Picture({ item, className }: PictureProps) {
  const preview = useCallback(
    (node: HTMLImageElement | null) => {
      if (!node || !(item instanceof File)) return
      const url = URL.createObjectURL(item)
      node.src = url
      return () => URL.revokeObjectURL(url)
    },
    [item],
  )
  return (
    <img
      ref={preview}
      draggable={false}
      loading="lazy"
      className={className}
      src={!(item instanceof File) ? '/api/images/' + item : undefined}
      alt={!(item instanceof File) ? 'Attached image' : item.name}
    />
  )
}

interface GalleryProps {
  readonly items: readonly ImageSource[]
  readonly remove?: (index: number) => void
}
export function ChatGallery({ items, remove }: GalleryProps) {
  const [index, setIndex] = useState<number | null>(null)
  const current = index === null ? undefined : items[index]
  const step = (delta: number) =>
    setIndex(i => (i === null ? null : (i + delta + items.length) % items.length))
  return (
    <>
      <div
        className={
          remove
            ? 'flex gap-2 overflow-x-auto px-2 py-1.5'
            : 'flex max-w-full flex-wrap justify-end gap-1.5'
        }
      >
        {items.map((item, i) => (
          <div
            key={!(item instanceof File) ? item : fileKey(item)}
            className="relative max-w-full shrink-0"
          >
            <button
              type="button"
              aria-label={'Preview image ' + (i + 1)}
              onClick={() => setIndex(i)}
              className={
                remove
                  ? 'block cursor-zoom-in rounded-lg'
                  : 'block max-w-full cursor-zoom-in rounded-2xl rounded-br-md border bg-white p-1'
              }
            >
              <Picture
                item={item}
                className={
                  remove
                    ? 'size-10 rounded-lg border bg-white object-cover'
                    : 'max-h-40 max-w-full rounded-xl object-contain sm:max-w-52'
                }
              />
            </button>
            {remove && (
              <button
                type="button"
                aria-label={'Remove image ' + (i + 1)}
                className="absolute -right-1 -top-1 grid size-4 place-items-center rounded-full bg-zinc-800 text-white ring-1 ring-white"
                onClick={() => remove(i)}
              >
                <X className="size-3" />
              </button>
            )}
          </div>
        ))}
      </div>
      {current !== undefined && (
        <Dialog.Root
          open
          onOpenChange={open => {
            if (!open) setIndex(null)
          }}
        >
          <Dialog.Portal>
            <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/85" />
            <Dialog.Popup
              className="fixed inset-0 z-50 text-white outline-none"
              onKeyDown={e => {
                if (e.key === 'ArrowLeft') step(-1)
                if (e.key === 'ArrowRight') step(1)
              }}
            >
              <Dialog.Title className="sr-only">Image preview</Dialog.Title>
              <ExpandedImage key={index} item={current} close={() => setIndex(null)} />
              <Dialog.Close
                aria-label="Close image preview"
                className="absolute right-4 top-4 rounded-full bg-black/50 p-2 hover:bg-black/80"
              >
                <X className="size-5" />
              </Dialog.Close>
              {items.length > 1 && (
                <>
                  <button
                    type="button"
                    aria-label="Previous image"
                    onClick={() => step(-1)}
                    className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full bg-black/50 p-2"
                  >
                    <ChevronLeft />
                  </button>
                  <button
                    type="button"
                    aria-label="Next image"
                    onClick={() => step(1)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-black/50 p-2"
                  >
                    <ChevronRight />
                  </button>
                  <div className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-3 py-1 text-xs">
                    {(index ?? 0) + 1} / {items.length}
                  </div>
                </>
              )}
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
      )}
    </>
  )
}
interface ExpandedProps {
  readonly item: ImageSource
  readonly close: () => void
}
function ExpandedImage({ item, close }: ExpandedProps) {
  const [zoom, setZoom] = useState(1)
  const viewport = useRef<HTMLDivElement>(null)
  const picture = useRef<HTMLButtonElement>(null)
  const [baseWidth, setBaseWidth] = useState(0)
  function resize(next: number) {
    if (zoom === 1) setBaseWidth(picture.current?.clientWidth ?? 0)
    setZoom(Math.max(1, Math.min(6, next)))
  }
  useLayoutEffect(() => {
    const node = viewport.current
    if (node && zoom > 1)
      node.scrollTo(
        (node.scrollWidth - node.clientWidth) / 2,
        (node.scrollHeight - node.clientHeight) / 2,
      )
  }, [zoom])
  const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(
    null,
  )
  return (
    <div
      ref={viewport}
      className="absolute inset-0 flex overflow-auto overscroll-contain scrollbar-gutter-both scrollbar-hide"
      onWheel={e => resize(zoom * Math.exp(-e.deltaY / 500))}
      onPointerDown={e => {
        const node = e.currentTarget
        drag.current = {
          x: e.clientX,
          y: e.clientY,
          left: node.scrollLeft,
          top: node.scrollTop,
          moved: false,
        }
        if (zoom > 1 && e.target instanceof HTMLElement) e.target.setPointerCapture(e.pointerId)
      }}
      onPointerMove={e => {
        const start = drag.current
        if (!start || !e.buttons || zoom === 1) return
        const dx = e.clientX - start.x,
          dy = e.clientY - start.y
        if (Math.abs(dx) + Math.abs(dy) > 4) start.moved = true
        e.currentTarget.scrollTo(start.left - dx, start.top - dy)
      }}
    >
      <button
        type="button"
        className="absolute inset-0"
        aria-label="Dismiss preview"
        tabIndex={-1}
        onClick={close}
      />
      <button
        ref={picture}
        type="button"
        aria-label={zoom === 1 ? 'Zoom in' : 'Reset zoom'}
        className="relative m-auto shrink-0"
        style={{ width: zoom === 1 ? 'auto' : baseWidth * zoom }}
        onClick={() => {
          if (!drag.current?.moved) resize(zoom === 1 ? 2 : 1)
        }}
      >
        <Picture
          item={item}
          className={
            zoom === 1
              ? 'max-h-[88dvh] max-w-[90vw] cursor-zoom-in object-contain'
              : 'w-full cursor-zoom-out touch-none'
          }
        />
      </button>
    </div>
  )
}
