export const mount: Agent.UI.Mount = (root, ctx) => {
  const wrapper = document.createElement('div')
  wrapper.style.cssText = `height:100%;box-sizing:border-box;padding:16px;font:14px ui-sans-serif,system-ui,sans-serif;color:var(--foreground);background:var(--background);`
  const title = document.createElement('strong')
  title.textContent = 'Example plugin'
  const detail = document.createElement('p')
  detail.style.cssText = 'margin:8px 0 0;color:var(--muted-foreground);'
  detail.textContent = `${ctx.plugin} · ${ctx.agentId} · ${ctx.theme}`
  wrapper.append(title, detail)
  root.append(wrapper)
  return () => {
    wrapper.remove()
  }
}
