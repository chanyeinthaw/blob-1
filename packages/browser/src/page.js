// Runs beside a page's own scripts while the owner uses it. Tells their screen where one can type, so that a
// phone opens its keyboard at once, and hands over drop-down lists, which Chrome would draw outside the page.
{
  const say = v => blobSay(JSON.stringify(v))
  const kindOf = e =>
    e.type === 'password'
      ? 'password'
      : e.inputMode || (e instanceof HTMLInputElement ? e.type : 'text')
  const boxOf = e => {
    const r = e.getBoundingClientRect()
    return [r.x, r.y, r.width, r.height].map(Math.round)
  }
  const isSeen = ([, y, w, h]) => w > 1 && h > 1 && y < innerHeight && y + h > 0
  const start = () => {
    // Another screen may have started it before.
    globalThis.blobStop?.()
    const listeners = new AbortController()
    const { signal } = listeners
    const mute = 'button submit reset checkbox radio file image range color hidden'.split(' ')
    const takesText = e =>
      e instanceof HTMLTextAreaElement ||
      (e instanceof HTMLInputElement && !mute.includes(e.type)) ||
      e?.isContentEditable === true
    const focused = () => {
      let e = document.activeElement
      while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement
      return e && takesText(e) ? e : null
    }
    let list = null
    let told = ''
    const look = () => {
      const at = focused()
      const all = new Set(document.querySelectorAll('input,textarea,[contenteditable]'))
      if (at) all.add(at)
      const fields = []
      for (const e of all) {
        if (!takesText(e) || e.disabled || e.readOnly) continue
        const box = boxOf(e)
        if (!isSeen(box)) continue
        fields.push({ box, kind: kindOf(e), focus: e === at })
        if (fields.length === 100) break
      }
      // Whether it cannot be scrolled further down, so that a phone may lift it over what covers its end.
      const root = document.scrollingElement ?? document.documentElement
      const low = root.scrollTop + innerHeight >= root.scrollHeight - 2
      const now = JSON.stringify({
        t: 'page',
        url: location.href,
        title: document.title,
        low,
        fields,
      })
      if (now === told) return
      told = now
      try {
        blobSay(now)
      } catch {
        clearInterval(timer)
      }
    }
    const timer = setInterval(look, 120)
    globalThis.blobStop = () => {
      clearInterval(timer)
      listeners.abort()
    }
    addEventListener('focusin', look, { capture: true, signal })
    addEventListener('focusout', look, { capture: true, signal })
    const onSelect = e => {
      const s = e.composedPath()[0]?.closest?.('select')
      if (!s || s.multiple || s.size > 1 || s.disabled) return
      e.preventDefault()
      s.focus()
      list = s
      say({
        t: 'select',
        box: boxOf(s),
        at: s.selectedIndex,
        options: Array.from(s.options, o => ({
          label: o.label,
          off: o.disabled || o.parentElement.disabled === true,
        })),
      })
    }
    addEventListener('mousedown', onSelect, { capture: true, signal })
    // A finger seldom hits a small link, so a near miss counts for what is nearest.
    const uses =
      'a[href],button,input,select,textarea,label,summary,iframe,video,[contenteditable],[onclick],[tabindex],' +
      'button link checkbox radio switch tab menuitem option'
        .split(' ')
        .map(r => `[role=${r}]`)
        .join()
    addEventListener(
      'blob-aim',
      e => {
        const [x, y, reach] = e.detail.split(' ').map(Number)
        let best = [x, y]
        if (!document.elementFromPoint(x, y)?.closest(uses)) {
          let near = reach
          for (const u of document.querySelectorAll(uses)) {
            const r = u.getBoundingClientRect()
            if (r.width < 2 || r.height < 2 || (r.width > innerWidth * 0.9 && r.height > 200))
              continue
            const to = [
              Math.min(Math.max(x, r.left + 1), r.right - 1),
              Math.min(Math.max(y, r.top + 1), r.bottom - 1),
            ]
            const far = Math.hypot(to[0] - x, to[1] - y)
            if (far < near && u.contains(document.elementFromPoint(to[0], to[1])))
              [near, best] = [far, to]
          }
        }
        say({ t: 'aim', x: best[0], y: best[1] })
      },
      { signal },
    )
    addEventListener(
      'blob-pick',
      e => {
        if (!list?.options[e.detail]) return
        list.selectedIndex = e.detail
        list.dispatchEvent(new Event('input', { bubbles: true }))
        list.dispatchEvent(new Event('change', { bubbles: true }))
        list = null
      },
      { signal },
    )
  }
  if (window === top) start()
}
