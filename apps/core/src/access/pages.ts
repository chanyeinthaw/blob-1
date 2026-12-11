const escapeHtml = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

const escapeAttribute = (value: string) =>
  escapeHtml(value).replaceAll('"', '&quot;').replaceAll("'", '&#39;')

const styles =
  'body{font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem;color:#111}' +
  'h1{font-size:1.1rem}input{width:100%;box-sizing:border-box;padding:.6rem .9rem;border:1px solid #ccc;border-radius:999px;font:inherit;margin-bottom:.75rem}' +
  'button{padding:.55rem 1.2rem;border:0;border-radius:999px;background:#111;color:#fff;font:inherit;cursor:pointer}' +
  'p{color:#555}'

const accessPage = (status: number, title: string, body: string) => {
  const safeTitle = escapeHtml(title)
  const html =
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${safeTitle}</title>` +
    `<style>${styles}</style></head><body><h1>${safeTitle}</h1>${body}</body></html>`
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'content-security-policy':
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  })
}

const errorText = (error: string | undefined) =>
  error === undefined ? '' : `<p>${escapeHtml(error)}</p>`

const formInput = (type: string, name: string, label: string, autocomplete: string) =>
  `<input type="${type}" name="${escapeAttribute(name)}" aria-label="${escapeAttribute(label)}" autocomplete="${autocomplete}" autofocus required>`

export const redirect = (location: string) =>
  new Response(null, { status: 303, headers: { location } })

export const setupPage = (status = 200, error?: string) =>
  accessPage(
    status,
    'Set up Blob-1',
    `${errorText(error)}<form method="post">${formInput('password', 'appKey', 'App key', 'off')}${formInput('password', 'password', 'Web password', 'new-password')}<button type="submit">Set up</button></form>`,
  )

export const signInPage = (status = 200, error?: string) =>
  accessPage(
    status,
    'Sign in',
    `${errorText(error)}<form method="post">${formInput('password', 'password', 'Web password', 'current-password')}<button type="submit">Sign in</button></form>`,
  )

export const unlockPage = (status = 200, error?: string) =>
  accessPage(
    status,
    'Unlock Blob-1',
    `${errorText(error)}<form method="post">${formInput('password', 'appKey', 'App key', 'off')}<button type="submit">Unlock</button></form>`,
  )
