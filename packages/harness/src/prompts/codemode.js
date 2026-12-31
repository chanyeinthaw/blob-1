// What a code mode program finds around it, modelled on opencode's: `tools`, `search`, `fetch`, `Bun` and `path`.
// `codemode.blood` puts this before every program. `tools`, `Bun`, `path`, `__catalog` and `__cwd` exist already, and
// every call on `tools` goes to the host.
// The host has `__call`, which answers later, and `__sync`, which answers at once.
const { fetch, search, __miss } = (() => {
  // Which file each BunFile is. A program returning one gets its plain fields only.
  const files = new Map()
  const isObject = value => typeof value === 'object' && value !== null
  const plain = name => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)

  // ---- Bytes ----
  const isBytes = value => value instanceof Uint8Array || value instanceof ArrayBuffer
  const view = value => (value instanceof ArrayBuffer ? new Uint8Array(value) : value)
  const buffer = bytes => bytes.slice().buffer
  // What crosses to the host: text as it is, bytes as base64.
  const packed = value =>
    isBytes(value) ? { base64: view(value).toBase64() } : { text: String(value) }
  const unpacked = value =>
    value.base64 === undefined
      ? new TextEncoder().encode(value.text)
      : Uint8Array.fromBase64(value.base64)
  const asText = value =>
    value.base64 === undefined
      ? value.text
      : new TextDecoder().decode(Uint8Array.fromBase64(value.base64))

  // ---- Files ----
  const sync = (op, input) => {
    const reply = JSON.parse(__sync(op, JSON.stringify(input)))
    if (reply.code !== undefined) {
      throw Object.assign(new Error(`${reply.code}: ${reply.message}, ${op} '${input.path}'`), {
        code: reply.code,
        syscall: op,
        path: input.path,
      })
    }
    return reply.value
  }

  // ---- Dates ----
  // The interpreter ignores `timeZone` and writes UTC, so a date is first moved to what clocks there show.
  for (const name of ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']) {
    const inUtc = Date.prototype[name]
    Date.prototype[name] = function (locales, options) {
      const zone = options?.timeZone
      if (zone === undefined || Number.isNaN(this.getTime()))
        return inUtc.call(this, locales, options)
      const there = sync('zone', { zone: String(zone), at: this.toISOString() })
      if (there === null) throw new RangeError(`Invalid time zone specified: ${zone}`)
      return inUtc.call(new Date(there), locales)
    }
  }

  const supports = (api, options, known) => {
    const other = Object.keys(options ?? {}).find(key => !known.includes(key))
    if (other !== undefined)
      throw new TypeError(
        `${api} does not support the "${other}" option in Code Mode. Supported options: ${known.join(', ')}.`,
      )
  }
  const toPath = value => {
    const text = String(value)
    return text.startsWith('file://') ? decodeURIComponent(text.slice(7)) : text
  }
  const TYPES = {
    txt: 'text/plain;charset=utf-8',
    log: 'text/plain;charset=utf-8',
    js: 'text/javascript;charset=utf-8',
    mjs: 'text/javascript;charset=utf-8',
    ts: 'text/javascript;charset=utf-8',
    tsx: 'text/javascript;charset=utf-8',
    json: 'application/json;charset=utf-8',
    html: 'text/html;charset=utf-8',
    css: 'text/css;charset=utf-8',
    md: 'text/markdown',
    csv: 'text/csv',
    yaml: 'text/yaml',
    yml: 'text/yaml',
    toml: 'application/toml',
    xml: 'application/xml',
    pdf: 'application/pdf',
    zip: 'application/zip',
    gz: 'application/gzip',
    svg: 'image/svg+xml',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    mp3: 'audio/mpeg',
    wav: 'audio/x-wav',
    mp4: 'video/mp4',
  }

  const write = async (to, data, options) => {
    const path = files.has(to) ? files.get(to).path : to
    const rest = { path, parents: options?.createPath !== false, append: options?.append === true }
    if (files.has(data) && !files.get(data).range)
      return sync('copy', { ...rest, from: files.get(data).path })
    if (
      typeof data === 'string' ||
      typeof data === 'number' ||
      typeof data === 'boolean' ||
      isBytes(data)
    )
      return sync('write', { ...rest, ...packed(data) })
    const read = isObject(data) ? (data.bytes ?? data.arrayBuffer ?? data.text) : undefined
    if (typeof read !== 'function')
      throw new TypeError(
        'Bun.write expects a string, a Uint8Array, an ArrayBuffer, a BunFile, or a Response as the data to write.',
      )
    return sync('write', { ...rest, ...packed(await read()) })
  }
  const makeFile = (handle, type, size, lastModified) => {
    const read = () => sync('read', { path: handle.path, ...handle.range })
    const bytes = async () => unpacked(read())
    const text = async () => asText(read())
    const unlink = async () => sync('unlink', { path: handle.path })
    const stats = async () => {
      const info = sync('stat', { path: handle.path })
      if (info === null)
        throw Object.assign(new Error(`ENOENT: no such file or directory, stat '${handle.path}'`), {
          code: 'ENOENT',
          syscall: 'stat',
          path: handle.path,
        })
      return {
        size: info.size,
        mtimeMs: info.mtimeMs,
        mtime: new Date(info.mtimeMs),
        isFile: () => info.type === 'file',
        isDirectory: () => info.type === 'directory',
        isSymbolicLink: () => false,
      }
    }
    const index = (value, fallback) =>
      typeof value !== 'number'
        ? fallback
        : value < 0
          ? Math.max(size + value, 0)
          : Math.min(value, size)
    const file = {
      name: handle.path,
      type,
      size,
      lastModified,
      text,
      bytes,
      json: async () => JSON.parse(await text()),
      arrayBuffer: async () => buffer(await bytes()),
      exists: async () => sync('stat', { path: handle.path })?.type === 'file',
      stat: stats,
      slice: (...args) => {
        const start = index(args[0], 0)
        const length = Math.max(index(args[1], size) - start, 0)
        return makeFile(
          { path: handle.path, range: { offset: (handle.range?.offset ?? 0) + start, length } },
          args.find(item => typeof item === 'string') ?? type,
          length,
          lastModified,
        )
      },
      write: data => write(handle.path, data),
      delete: unlink,
      unlink,
      writer: options => {
        supports('A file writer', options, ['highWaterMark'])
        let chunks = []
        let waiting = 0
        let started = false
        const flush = async () => {
          let total = 0
          for (const chunk of chunks) {
            total += sync('write', {
              path: handle.path,
              parents: false,
              append: started,
              ...packed(chunk),
            })
            started = true
          }
          chunks = []
          waiting = 0
          return total
        }
        return {
          write: chunk => {
            if (typeof chunk !== 'string' && !isBytes(chunk))
              throw new TypeError('A file writer takes a string, a Uint8Array, or an ArrayBuffer.')
            const length =
              typeof chunk === 'string'
                ? new TextEncoder().encode(chunk).length
                : view(chunk).length
            chunks.push(chunk)
            waiting += length
            return waiting < (options?.highWaterMark ?? Infinity)
              ? length
              : flush().then(() => length)
          },
          flush,
          end: flush,
        }
      },
    }
    files.set(file, handle)
    return file
  }

  // ---- Glob ----
  const globRegex = pattern => {
    let out = ''
    let depth = 0
    for (let i = 0; i < pattern.length; i++) {
      const c = pattern[i]
      if (c === '*' && pattern[i + 1] === '*') {
        const starts = i === 0 || pattern[i - 1] === '/'
        if (starts && pattern[i + 2] === '/') {
          out += '(?:[^/]+/)*'
          i += 2
        } else {
          out += '.*'
          i += 1
        }
      } else if (c === '*') {
        out += '[^/]*'
      } else if (c === '?') {
        out += '[^/]'
      } else if (c === '[' && pattern.indexOf(']', i + 2) > 0) {
        const end = pattern.indexOf(']', i + 2)
        out +=
          '[' +
          pattern
            .slice(i + 1, end)
            .replace(/^[!^]/, '^')
            .replace(/\\/g, '\\\\') +
          ']'
        i = end
      } else if (c === '{') {
        out += '(?:'
        depth += 1
      } else if (c === '}' && depth > 0) {
        out += ')'
        depth -= 1
      } else if (c === ',' && depth > 0) {
        out += '|'
      } else if (c === '\\' && i + 1 < pattern.length) {
        i += 1
        out += pattern[i].replace(/[^A-Za-z0-9_]/, '\\$&')
      } else {
        out += c.replace(/[.+^$()|[\]{}\\]/, '\\$&')
      }
    }
    return new RegExp('^' + out + '$')
  }
  class Glob {
    constructor(pattern) {
      if (typeof pattern !== 'string') throw new TypeError('Bun.Glob expects a pattern string.')
      this.pattern = pattern.replace(/^(\.\/)+/, '')
      this.regex = globRegex(this.pattern)
    }
    match(name) {
      return this.regex.test(name)
    }
    scanSync(given) {
      const options = typeof given === 'string' ? { cwd: given } : (given ?? {})
      supports('A Bun.Glob scan', options, ['cwd', 'dot', 'absolute', 'onlyFiles'])
      const cwd = options.cwd ?? '.'
      const segments = this.pattern.split('/')
      const wild = segments.findIndex(segment => /[*?[\]{}]/.test(segment))
      const rooted = this.pattern.startsWith('/')
      // The fixed part of the pattern is where listing starts.
      const fixed = (wild < 0 ? segments : segments.slice(0, wild)).join('/') || (rooted ? '/' : '')
      const root = rooted ? fixed : path.join(cwd, fixed)
      const full = name =>
        options.absolute === true ? path.resolve(rooted ? '/' : cwd, name) : name
      const wanted = type => options.onlyFiles === false || type === 'file'
      if (wild < 0) {
        const info = sync('stat', { path: root })
        return info !== null && wanted(info.type) ? [full(this.pattern)] : []
      }
      if (wild > 0 && sync('stat', { path: root })?.type !== 'directory') return []
      const hidden =
        options.dot === true || segments.slice(wild).some(segment => /(^|[{,(|])\./.test(segment))
      const entries = sync('scandir', {
        path: root,
        hidden,
        depth: this.pattern.includes('**') ? 1000000 : segments.length - wild,
      })
      const prefix = fixed === '' || fixed === '/' ? fixed : fixed + '/'
      return entries
        .filter(([name, type]) => wanted(type) && this.regex.test(prefix + name))
        .map(([name]) => full(prefix + name))
    }
    scan(options) {
      return this.scanSync(options)
    }
  }
  Object.assign(Bun, {
    file: (input, options) => {
      supports('Bun.file', options, ['type'])
      const name = toPath(input)
      const info = sync('stat', { path: name })
      return makeFile(
        { path: name },
        options?.type ??
          TYPES[path.extname(name).slice(1).toLowerCase()] ??
          'application/octet-stream',
        info?.size ?? 0,
        Math.trunc(info?.mtimeMs ?? 2 ** 52 - 1),
      )
    },
    write: async (to, data, options) => {
      supports('Bun.write', options, ['createPath'])
      if (typeof to !== 'string' && !(to instanceof URL) && !files.has(to))
        throw new TypeError('Bun.write expects a path or a BunFile to write to.')
      return write(to instanceof URL ? toPath(to) : to, data, options)
    },
    Glob,
  })

  // ---- Paths ----
  const normalize = value => {
    const out = []
    for (const part of value.split('/')) {
      if (part === '' || part === '.') continue
      if (part === '..' && out.length > 0 && out[out.length - 1] !== '..') out.pop()
      else if (part !== '..' || !value.startsWith('/')) out.push(part)
    }
    const body = out.join('/')
    if (value.startsWith('/')) return '/' + body + (body !== '' && value.endsWith('/') ? '/' : '')
    return body === '' ? '.' : body + (value.endsWith('/') ? '/' : '')
  }
  const resolve = (...parts) => {
    let out = ''
    for (const part of [...parts].reverse()) {
      if (part === '') continue
      out = out === '' ? part : part + '/' + out
      if (part.startsWith('/')) break
    }
    const whole = normalize(out.startsWith('/') ? out : __cwd + '/' + out)
    return whole.length > 1 ? whole.replace(/\/$/, '') : whole
  }
  const basename = (value, ending) => {
    const name = value.replace(/\/+$/, '').split('/').pop()
    return ending !== undefined && name !== ending && name.endsWith(ending)
      ? name.slice(0, -ending.length)
      : name
  }
  const dirname = value => {
    const trimmed = value.replace(/\/+$/, '')
    const at = trimmed.lastIndexOf('/')
    return at < 0
      ? value.startsWith('/')
        ? '/'
        : '.'
      : trimmed.slice(0, at).replace(/\/+$/, '') || '/'
  }
  const extname = value => {
    const name = basename(value)
    const at = name.lastIndexOf('.')
    return at <= 0 ? '' : name.slice(at)
  }
  Object.assign(path, {
    sep: '/',
    delimiter: ':',
    normalize,
    resolve,
    basename,
    dirname,
    extname,
    isAbsolute: value => value.startsWith('/'),
    join: (...parts) => normalize(parts.filter(part => part !== '').join('/')),
    relative: (from, to) => {
      const left = resolve(from).split('/').filter(Boolean)
      const right = resolve(to).split('/').filter(Boolean)
      let same = 0
      while (same < left.length && same < right.length && left[same] === right[same]) same++
      return [...left.slice(same).map(() => '..'), ...right.slice(same)].join('/')
    },
    parse: value => {
      const base = basename(value)
      const ext = extname(value)
      const root = value.startsWith('/') ? '/' : ''
      return {
        root,
        dir: value.includes('/') ? dirname(value) : '',
        base,
        ext,
        name: ext === '' ? base : base.slice(0, -ext.length),
      }
    },
    format: parts => {
      const base = parts.base ?? (parts.name ?? '') + (parts.ext ?? '')
      const dir = parts.dir ?? parts.root ?? ''
      return dir === '' ? base : dir.endsWith('/') ? dir + base : dir + '/' + base
    },
  })
  path.posix = { ...path }

  // ---- fetch ----
  const fetch = async (input, init) => {
    const url = String(input).split('#')[0]
    const target = new URL(url)
    if (target.protocol === 'file:') throw new Error('fetch cannot be used for filesystem access.')
    if (target.username || target.password)
      throw new TypeError('fetch cannot be used with credentials in the URL.')
    const headers = new Headers(init?.headers ?? {})
    let body = init?.body ?? null
    if (files.has(body)) {
      if (!headers.has('content-type')) headers.set('content-type', body.type)
      body = await body.bytes()
    } else if (body instanceof URLSearchParams) {
      if (!headers.has('content-type'))
        headers.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8')
      body = body.toString()
    } else if (typeof body === 'string') {
      if (!headers.has('content-type')) headers.set('content-type', 'text/plain;charset=UTF-8')
    } else if (body !== null && !isBytes(body)) {
      throw new TypeError(
        'A fetch body must be a string, a Uint8Array, an ArrayBuffer, URLSearchParams, or a file from Bun.file().',
      )
    }
    const redirect = init?.redirect ?? 'follow'
    const reply = await __call('fetch', {
      url,
      method: String(init?.method ?? 'GET').toUpperCase(),
      headers: [...headers].map(([name, value]) => [name, value]),
      follow: redirect === 'follow',
      ...(body === null ? {} : packed(body)),
    })
    if (redirect === 'error' && reply.status >= 300 && reply.status < 400)
      throw new TypeError(`fetch got a redirect from ${url} with redirect: "error".`)
    const bytes = async () => unpacked(reply)
    const text = async () => asText(reply)
    return {
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      statusText: '',
      url: reply.url,
      redirected: reply.url !== url && reply.url !== target.href,
      headers: new Headers(reply.headers),
      text,
      bytes,
      json: async () => JSON.parse(await text()),
      arrayBuffer: async () => buffer(await bytes()),
    }
  }

  // ---- Tools ----
  const expression = parts =>
    'tools' +
    parts.map(part => (plain(part) ? '.' + part : '[' + JSON.stringify(part) + ']')).join('')

  // ---- Signatures ----
  const doc = (schema, pad) => {
    const tags = []
    if (schema.default !== undefined) tags.push('@default ' + JSON.stringify(schema.default))
    if (typeof schema.format === 'string') tags.push('@format ' + schema.format)
    if (schema.type === 'integer') tags.push('@integer')
    for (const key of ['minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems'])
      if (typeof schema[key] === 'number' && Math.abs(schema[key]) < Number.MAX_SAFE_INTEGER)
        tags.push(`@${key} ${schema[key]}`)
    const lines = [...String(schema.description ?? '').split('\n'), tags.join(' ')]
      .map(line => line.trimEnd().replaceAll('*/', '* /'))
      .filter(line => line !== '')
    if (lines.length === 0) return ''
    return lines.length === 1
      ? `${pad}/** ${lines[0]} */\n`
      : `${pad}/**\n${lines.map(line => `${pad} * ${line}\n`).join('')}${pad} */\n`
  }
  const show = (schema, defs, depth, seen) => {
    if (!isObject(schema) || depth > 12) return 'unknown'
    const known = { ...defs, ...schema.definitions, ...schema.$defs }
    const inner = item => show(item, known, depth + 1, seen)
    if (schema.$ref) {
      const name = String(schema.$ref).split('/').pop()
      return known[name] === undefined || seen.includes(name)
        ? 'unknown'
        : show(known[name], known, depth, [...seen, name])
    }
    if (schema.const !== undefined) return JSON.stringify(schema.const)
    if (schema.enum) return schema.enum.map(item => JSON.stringify(item)).join(' | ')
    const options = schema.anyOf ?? schema.oneOf
    if (options) return [...new Set(options.map(inner))].join(' | ')
    if (schema.allOf) return schema.allOf.map(inner).join(' & ')
    if (Array.isArray(schema.type))
      return schema.type.map(type => inner({ ...schema, type })).join(' | ')
    if (schema.type === 'string' || schema.type === 'boolean' || schema.type === 'null')
      return schema.type
    if (schema.type === 'number' || schema.type === 'integer') return 'number'
    if (schema.type === 'array') return `Array<${inner(schema.items ?? {})}>`
    if (schema.type !== 'object' && !schema.properties) return 'unknown'
    const pad = '  '.repeat(depth + 1)
    const lines = Object.entries(schema.properties ?? {}).map(
      ([name, value]) =>
        `${doc(value, pad)}${pad}${plain(name) ? name : JSON.stringify(name)}${schema.required?.includes(name) ? '' : '?'}: ${inner(value)},`,
    )
    if (isObject(schema.additionalProperties))
      lines.push(`${pad}[key: string]: ${inner(schema.additionalProperties)},`)
    return lines.length === 0 ? '{}' : `{\n${lines.join('\n')}\n${'  '.repeat(depth)}}`
  }
  const signature = tool =>
    tool.signature ??
    `${expression(tool.path)}(input: ${show(tool.input ?? {}, {}, 0, [])}): Promise<${tool.output ? show(tool.output, {}, 0, []) : 'unknown'}>`

  // ---- Search: field-weighted BM25 with a preference for short names ----
  const WEIGHTS = { name: 3, namespace: 2, description: 1, parameters: 0.3 }
  const stem = word => {
    if (word.length > 4 && word.endsWith('ies')) return word.slice(0, -3) + 'y'
    if (word.length > 4 && /(?:ss|sh|ch|x|z|us)es$/.test(word)) return word.slice(0, -2)
    return word.length > 2 && word.endsWith('s') && !/(?:ss|us|is)$/.test(word)
      ? word.slice(0, -1)
      : word
  }
  const split = text =>
    text
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^\p{L}\p{M}\p{N}]+/u)
      .filter(word => word !== '')
  const words = text =>
    [
      ...split(text),
      ...(text.match(/[A-Za-z0-9]*[a-z0-9][A-Z][A-Za-z0-9]*/g) ?? []).map(word =>
        word.toLowerCase(),
      ),
    ].map(stem)
  let index
  const indexed = () => {
    if (index) return index
    const fields = __catalog.map(tool => ({
      name: words(tool.path.at(-1)),
      namespace: tool.path.slice(0, -1).flatMap(words),
      description: words(tool.description),
      parameters: Object.keys(tool.input?.properties ?? {}).flatMap(words),
    }))
    const postings = new Map()
    const average = {}
    for (const field of Object.keys(WEIGHTS))
      average[field] =
        fields.reduce((sum, entry) => sum + entry[field].length, 0) / fields.length || 1
    fields.forEach((entry, at) => {
      for (const field of Object.keys(WEIGHTS)) {
        const weight = WEIGHTS[field] / (0.25 + (0.75 * entry[field].length) / average[field])
        for (const word of entry[field]) {
          if (!postings.has(word)) postings.set(word, new Map())
          postings.get(word).set(at, (postings.get(word).get(at) ?? 0) + weight)
        }
      }
    })
    index = postings
    return index
  }
  const rank = query => {
    const postings = indexed()
    const scores = new Map()
    for (const term of words(query)) {
      const best = new Map()
      for (const [word, found] of postings) {
        const factor = word === term ? 1 : term.length >= 4 && word.startsWith(term) ? 0.3 : 0
        if (factor === 0) continue
        const rarity = Math.log(1 + (__catalog.length - found.size + 0.5) / (found.size + 0.5))
        for (const [at, weight] of found)
          best.set(
            at,
            Math.max(best.get(at) ?? 0, (factor * rarity * weight * 2.2) / (weight + 1.2)),
          )
      }
      for (const [at, score] of best) scores.set(at, (scores.get(at) ?? 0) + score)
    }
    return [...scores]
      .map(([at, score]) => [
        __catalog[at],
        score * (1 + 0.5 / Math.max(1, split(__catalog[at].path.at(-1)).length)),
      ])
      .sort((left, right) => right[1] - left[1])
      .map(([tool]) => tool)
  }
  const search = given => {
    const request = typeof given === 'string' ? { query: given } : (given ?? {})
    const query = (request.query ?? '').trim()
    const within = request.namespace?.replace(/^tools\./, '')
    const inside = tool =>
      within === undefined ||
      within === 'tools' ||
      tool.path.join('.') === within ||
      tool.path.join('.').startsWith(within + '.')
    const shown = tool => ({
      path: expression(tool.path),
      description: tool.description,
      signature: signature(tool),
    })
    const exact = __catalog.find(
      tool => inside(tool) && (expression(tool.path) === query || tool.path.join('.') === query),
    )
    if (exact) return { items: [shown(exact)], remaining: 0, next: null }
    const found = (query === '' ? __catalog : rank(query)).filter(inside)
    const from = request.offset ?? 0
    const items = found.slice(from, from + (request.limit ?? 10)).map(shown)
    const remaining = Math.max(0, found.length - from - items.length)
    return { items, remaining, next: remaining > 0 ? { offset: from + items.length } : null }
  }

  // What to say about a call to a path that is no tool, and what to try instead.
  const miss = name => {
    const parts = name.split('.')
    const hint = 'Use search to find available tools.'
    const paths = __catalog.map(tool => tool.path.join('.'))
    const under = __catalog.filter(tool => tool.path.join('.').startsWith(name + '.'))
    if (under.length === 0) {
      const inside = parts.length > 1 && paths.some(path => path.startsWith(parts[0] + '.'))
      const found = inside
        ? rank(parts.slice(1).join(' ')).filter(tool => tool.path[0] === parts[0])
        : rank(name)
      const closest = found.length > 0 ? ` Did you mean ${expression(found[0].path)}?` : ''
      return [`Unknown tool '${name}'.${closest}`, hint]
    }
    const ranked = rank(parts.at(-1)).filter(tool => under.includes(tool))
    const shown = [...ranked, ...under.filter(tool => !ranked.includes(tool))]
      .slice(0, 3)
      .map(tool => expression(tool.path))
    const last = shown.length > 1 ? `${shown.length > 2 ? ',' : ''} or ${shown.pop()}` : ''
    const more = under.length - Math.min(under.length, 3)
    return [
      `Tool '${name}' is not callable, it is a namespace. Did you mean ${shown.join(', ')}${last}?`,
      more > 0
        ? `${more} more under '${name}'. Use search({ namespace: ${JSON.stringify(name)} }) to list them.`
        : hint,
    ]
  }

  return { fetch, search, __miss: miss }
})()
