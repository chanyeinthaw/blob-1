// @effect-diagnostics nodeBuiltinImport:skip-file -- pinned workspace operations require file descriptors and O_NOFOLLOW, which FileSystem does not expose.
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import { Schema } from 'effect'

export class WorkspaceFileError extends Schema.TaggedError<
  WorkspaceFileError,
  { readonly brand: unique symbol }
>()('WorkspaceFileError', {
  message: Schema.String,
  code: Schema.UndefinedOr(Schema.String),
}) {}

interface OpenedFile {
  readonly handle: NodeFS.promises.FileHandle
  readonly size: number
}

const directoryFlags =
  NodeFS.constants.O_RDONLY | NodeFS.constants.O_DIRECTORY | NodeFS.constants.O_NOFOLLOW
const fileFlags =
  NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK
const createFlags =
  NodeFS.constants.O_WRONLY |
  NodeFS.constants.O_CREAT |
  NodeFS.constants.O_EXCL |
  NodeFS.constants.O_NOFOLLOW

const errorCode = (cause: unknown) =>
  cause instanceof Error && 'code' in cause ? String(cause.code) : undefined

const osMessage = (code: string | undefined) => {
  if (code === 'ENOENT') return 'No such file or directory'
  if (code === 'ENOTDIR') return 'Not a directory'
  if (code === 'EISDIR') return 'Is a directory'
  if (code === 'ELOOP') return 'Too many symbolic links encountered'
  if (code === 'EACCES' || code === 'EPERM') return 'Permission denied'
  if (code === 'EEXIST') return 'File exists'
  return undefined
}

const isWorkspaceFileError = Schema.is(WorkspaceFileError)

export const toWorkspaceFileError = (cause: unknown) => {
  if (isWorkspaceFileError(cause)) return cause
  const code = errorCode(cause)
  const message = osMessage(code)
  if (message !== undefined) return new WorkspaceFileError({ message, code })
  return new WorkspaceFileError({
    message: cause instanceof Error ? cause.message : String(cause),
    code,
  })
}

const fsCall = async <A>(operation: () => Promise<A>) => {
  try {
    return await operation()
  } catch (cause) {
    throw toWorkspaceFileError(cause)
  }
}

const fdPath = (fd: number, segment: string | undefined) =>
  segment === undefined ? `/proc/self/fd/${fd}` : `/proc/self/fd/${fd}/${segment}`

const closeQuietly = (handle: NodeFS.promises.FileHandle) => handle.close().catch(() => undefined)

const validateSharedFileName = (storedName: string) => {
  if (
    storedName === '' ||
    storedName === '.' ||
    storedName === '..' ||
    storedName.startsWith('.') ||
    storedName.includes('/') ||
    storedName.includes('\0')
  ) {
    throw new WorkspaceFileError({ message: 'invalid shared file name', code: 'EINVAL' })
  }
}

const procFdAvailable = async () => {
  try {
    return (await NodeFS.promises.stat('/proc/self/fd')).isDirectory()
  } catch {
    return false
  }
}

const openAnchoredDir = (parentFd: number, segment: string) =>
  fsCall(() => NodeFS.promises.open(fdPath(parentFd, segment), directoryFlags))

const openAnchoredFile = async (
  root: NodeFS.promises.FileHandle,
  segments: ReadonlyArray<string>,
) => {
  const fileName = segments.at(-1)
  if (fileName === undefined)
    throw new WorkspaceFileError({ message: 'empty path', code: 'EINVAL' })

  let parent: NodeFS.promises.FileHandle | undefined
  try {
    for (const segment of segments.slice(0, -1)) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- each directory descriptor must anchor the next lookup in sequence.
      const next = await openAnchoredDir((parent ?? root).fd, segment)
      // oxlint-disable-next-line eslint/no-await-in-loop -- the previous descriptor closes only after its child has been opened.
      if (parent !== undefined) await closeQuietly(parent)
      parent = next
    }
    const handle = await fsCall(() =>
      NodeFS.promises.open(fdPath((parent ?? root).fd, fileName), fileFlags),
    )
    return handle
  } finally {
    if (parent !== undefined) await closeQuietly(parent)
  }
}

const pathError = (message: string, code: string) => {
  throw new WorkspaceFileError({ message, code })
}

const openFallbackFile = async (canonicalPath: string, segments: ReadonlyArray<string>) => {
  let current = canonicalPath
  for (const [index, segment] of segments.entries()) {
    current = NodePath.join(current, segment)
    // oxlint-disable-next-line eslint/no-await-in-loop -- path components must be validated in order from the workspace root.
    const metadata = await fsCall(() => NodeFS.promises.lstat(current))
    if (metadata.isSymbolicLink()) {
      pathError('Too many symbolic links encountered', 'ELOOP')
    }
    if (index < segments.length - 1 && !metadata.isDirectory()) {
      pathError('Not a directory', 'ENOTDIR')
    }
  }
  return fsCall(() => NodeFS.promises.open(current, fileFlags))
}

const openedFile = async (handle: NodeFS.promises.FileHandle) => {
  try {
    const metadata = await fsCall(() => handle.stat())
    if (!metadata.isFile())
      throw new WorkspaceFileError({ message: 'not a regular file', code: 'EINVAL' })
    return { handle, size: metadata.size }
  } catch (cause) {
    await closeQuietly(handle)
    throw cause
  }
}

const withOpenedFile = async <A>(
  openHandle: () => Promise<NodeFS.promises.FileHandle>,
  use: (opened: OpenedFile) => Promise<A>,
) => {
  const handle = await openHandle()
  try {
    const opened = await openedFile(handle)
    return await use(opened)
  } finally {
    await closeQuietly(handle)
  }
}

export const openPinnedWorkspace = async (workspace: string) => {
  const canonicalPath = await fsCall(() => NodeFS.promises.realpath(workspace))
  const root = await fsCall(() => NodeFS.promises.open(canonicalPath, directoryFlags))
  const anchored = await procFdAvailable()

  const openFile = (segments: ReadonlyArray<string>) =>
    anchored ? openAnchoredFile(root, segments) : openFallbackFile(canonicalPath, segments)

  const fileTarget = async (segments: ReadonlyArray<string>) =>
    withOpenedFile(
      () => openFile(segments),
      async opened => ({
        path: NodePath.resolve(canonicalPath, ...segments),
        size: opened.size,
      }),
    )

  const createSharedFile = async (storedName: string, bytes: Uint8Array) => {
    validateSharedFileName(storedName)
    if (anchored) {
      await fsCall(() => NodeFS.promises.mkdir(fdPath(root.fd, 'shares'), { mode: 0o755 })).catch(
        cause => {
          if (!isWorkspaceFileError(cause) || cause.code !== 'EEXIST') throw cause
        },
      )
      const shares = await openAnchoredDir(root.fd, 'shares')
      try {
        const handle = await fsCall(() =>
          NodeFS.promises.open(fdPath(shares.fd, storedName), createFlags, 0o644),
        )
        try {
          await fsCall(() => handle.writeFile(bytes))
        } finally {
          await closeQuietly(handle)
        }
      } finally {
        await closeQuietly(shares)
      }
      return
    }

    const sharesPath = NodePath.join(canonicalPath, 'shares')
    await fsCall(() => NodeFS.promises.mkdir(sharesPath, { mode: 0o755 })).catch(cause => {
      if (!isWorkspaceFileError(cause) || cause.code !== 'EEXIST') throw cause
    })
    const sharesMetadata = await fsCall(() => NodeFS.promises.lstat(sharesPath))
    if (sharesMetadata.isSymbolicLink()) {
      pathError('Too many symbolic links encountered', 'ELOOP')
    }
    if (!sharesMetadata.isDirectory()) pathError('Not a directory', 'ENOTDIR')
    const target = NodePath.join(sharesPath, storedName)
    const handle = await fsCall(() => NodeFS.promises.open(target, createFlags, 0o644))
    try {
      await fsCall(() => handle.writeFile(bytes))
    } finally {
      await closeQuietly(handle)
    }
  }

  const removeSharedFile = async (storedName: string) => {
    validateSharedFileName(storedName)
    try {
      if (anchored) {
        const shares = await openAnchoredDir(root.fd, 'shares')
        try {
          await fsCall(() => NodeFS.promises.unlink(fdPath(shares.fd, storedName)))
        } finally {
          await closeQuietly(shares)
        }
      } else {
        const sharesPath = NodePath.join(canonicalPath, 'shares')
        const sharesMetadata = await fsCall(() => NodeFS.promises.lstat(sharesPath))
        if (sharesMetadata.isSymbolicLink()) {
          pathError('Too many symbolic links encountered', 'ELOOP')
        }
        await fsCall(() => NodeFS.promises.unlink(NodePath.join(sharesPath, storedName)))
      }
    } catch (cause) {
      const error = toWorkspaceFileError(cause)
      if (error.code !== 'ENOENT') throw error
    }
  }

  return {
    canonicalPath,
    canonicalId: `utf8:${canonicalPath}`,
    fileTarget,
    createSharedFile,
    removeSharedFile,
  }
}
