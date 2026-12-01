// Client half of the power button.
//
// Placement: the button lives INSIDE the rounded pill that dsh-mobile-plugin
// renders in the sidebar foot, so the pill reads as [power][phone][monitor] in
// one box. That pill belongs to another plugin, so this half is plain DOM (a
// plugin bundle cannot reach for react-dom's portal).
//
// The pill's owner keeps its phone icon at child index 0 and its monitor icon
// at the last index, and it re-runs that placement after every DOM mutation it
// sees, so re-ordering the children ourselves would make the two observers
// fight at frame rate. The visual order is therefore done with CSS `order:-1`
// while the DOM order stays whatever the pill owner enforces: same pixels, no
// DOM churn.
//
// Fallback: with no pill on the page (mobile plugin absent or not mounted yet)
// the button joins the settings row itself; if even that row is missing the
// node is hidden until the observer finds a home for it.
window.__ModuleLoader__.load({
  id: '@local/dsh-power-button',
  factory() {
    const NS = '@local/dsh-power-button'
    const RPC = { path: '/api', method: 'dsh-power/restart' }
    /** The pill dsh-mobile-plugin builds in the sidebar foot (data-dshm-footer-group). */
    const GROUP_SELECTOR = '[data-dshm-footer-group]'
    /** The settings row: the shell's launcher outlet lives here. */
    const ROW_ANCHOR = '[data-slot="settings.launcher"]'
    const SEAT_SELECTOR = '[data-slot="sidebar.settings"]'
    const SVG_NS = 'http://www.w3.org/2000/svg'

    const dictionaries = {
      zh: {
        title: '重启 DeepSeek Harness',
        trigger: '电源',
        body: '彻底退出（包括托盘图标）后自动重新打开，用于插件更新后需要重新加载的情况。',
        warn: '正在运行的任务和未保存的会话会被中断。',
        restart: '退出并重启',
        quit: '仅退出',
        cancel: '取消',
        sending: '正在退出…',
        restartSent: '正在重启，窗口会短暂关闭，请稍候。',
        quitSent: '正在退出。需要时请重新打开 DeepSeek Harness。',
        webOnly: '当前是网页版，界面上无法重启。请用桌面应用打开。',
        pendingHint: '已经有一次退出操作在进行中。',
        logHint: '日志',
        errors: {
          desktop_required: '当前不是桌面版，无法从界面重启。',
          pending: '已经有一次退出操作在进行中。',
          spawn_failed: '无法启动重启助手，请查看日志文件。',
          invalid_action: '不支持的操作。',
          request_failed: '请求失败，请稍后重试。',
        },
      },
      en: {
        title: 'Restart DeepSeek Harness',
        trigger: 'Power',
        body: 'Quits completely (including the tray icon) and starts the app again. Use it after a plugin update needs a full reload.',
        warn: 'Running tasks and unsaved sessions will be interrupted.',
        restart: 'Quit and restart',
        quit: 'Quit only',
        cancel: 'Cancel',
        sending: 'Quitting…',
        restartSent: 'Restarting. The window closes briefly.',
        quitSent: 'Quitting. Open DeepSeek Harness again when you need it.',
        webOnly: 'This is the web build, so the UI cannot restart it. Use the desktop app instead.',
        pendingHint: 'A quit is already in progress.',
        logHint: 'Log',
        errors: {
          desktop_required: 'Not running in the desktop app, so it cannot restart from here.',
          pending: 'A quit is already in progress.',
          spawn_failed: 'Could not start the restart helper. Check the log file.',
          invalid_action: 'Unsupported action.',
          request_failed: 'The request failed. Try again in a moment.',
        },
      },
    }

    // Locale lookups match keys literally, so nested groups are flattened to dotted keys.
    const flatten = (source, prefix = '') => Object.fromEntries(Object.entries(source).flatMap(([key, value]) => {
      const full = prefix ? `${prefix}.${key}` : key
      return value && typeof value === 'object' && !Array.isArray(value)
        ? Object.entries(flatten(value, full)) : [[full, value]]
    }))

    const STYLE = `
.dsh-power{position:relative;display:inline-flex;align-items:center;flex:none;order:-1}
.dsh-power[hidden]{display:none}
.dsh-power-trigger{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;margin:0;padding:0;border:0;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;flex:none;text-decoration:none}
.dsh-power[data-rail="true"] .dsh-power-trigger{width:36px;height:36px;border-radius:var(--dsw-radius-md,8px)}
.dsh-power-trigger:hover,.dsh-power-trigger[aria-expanded="true"]{background-color:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dsh-power-trigger:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,currentColor));outline-offset:-2px}
.dsh-power-popover{position:fixed;z-index:1100;box-sizing:border-box;width:304px;max-width:calc(100vw - 16px);padding:14px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.1));border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-specific-menu,Canvas);color:var(--dsw-alias-label-primary,CanvasText);box-shadow:var(--dsw-elevation-prominent,0 12px 32px rgba(0,0,0,.16));font-size:13px;line-height:1.5;text-align:left}
.dsh-power-popover[hidden]{display:none}
.dsh-power-popover h2{margin:0 0 8px;font-size:14px;font-weight:600}
.dsh-power-popover p{margin:0 0 8px}
.dsh-power-warn{color:var(--dsw-alias-state-warn-primary,#b26a00)}
.dsh-power-notice{color:var(--dsw-alias-state-error-primary,#c0392b)}
.dsh-power-muted{color:var(--dsw-alias-label-secondary)}
.dsh-power-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.dsh-power-actions button{font:inherit;min-height:30px;padding:5px 10px;border-radius:var(--dsw-radius-sm,6px);border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.12));background:transparent;color:inherit;cursor:pointer}
.dsh-power-actions button:hover:not(:disabled){background-color:var(--dsw-alias-interactive-bg-hover)}
.dsh-power-actions button:disabled{opacity:.55;cursor:default}
.dsh-power-actions button.dsh-power-danger{background:var(--dsw-alias-state-error-primary,#c0392b);border-color:transparent;color:#fff}
.dsh-power-actions button.dsh-power-danger:hover:not(:disabled){background:var(--dsw-alias-state-error-primary,#c0392b);filter:brightness(1.08)}
.dsh-power-actions button:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,currentColor);outline-offset:2px}
.dsh-power-log{margin:10px 0 0;font-size:11px;line-height:1.4;color:var(--dsw-alias-label-secondary);word-break:break-all}
`

    /** 24-canvas power glyph, same canvas and stroke as the phone/computer icons beside it. */
    function powerGlyph(doc, size) {
      const svg = doc.createElementNS(SVG_NS, 'svg')
      svg.setAttribute('viewBox', '0 0 24 24')
      svg.setAttribute('width', String(size))
      svg.setAttribute('height', String(size))
      svg.setAttribute('fill', 'none')
      svg.setAttribute('stroke', 'currentColor')
      svg.setAttribute('stroke-width', '1.7')
      svg.setAttribute('stroke-linecap', 'round')
      svg.setAttribute('stroke-linejoin', 'round')
      svg.setAttribute('aria-hidden', 'true')
      svg.setAttribute('focusable', 'false')
      for (const d of ['M12 3.2v8.3', 'M7.35 6.55a7.6 7.6 0 1 0 9.3 0']) {
        const path = doc.createElementNS(SVG_NS, 'path')
        path.setAttribute('d', d)
        svg.appendChild(path)
      }
      return svg
    }

    function mountPowerDock({ connection, t }) {
      const doc = document
      const host = doc.createElement('div')
      host.className = 'dsh-power'
      host.hidden = true

      const trigger = doc.createElement('button')
      trigger.type = 'button'
      trigger.className = 'dsh-power-trigger'
      trigger.setAttribute('aria-haspopup', 'dialog')
      trigger.setAttribute('aria-expanded', 'false')
      trigger.setAttribute('aria-label', t('trigger'))
      trigger.title = t('title')
      trigger.appendChild(powerGlyph(doc, 20))

      const popover = doc.createElement('div')
      popover.className = 'dsh-power-popover'
      popover.setAttribute('role', 'dialog')
      popover.setAttribute('aria-label', t('title'))
      popover.hidden = true

      host.append(trigger, popover)

      let alive = true
      let open = false
      let phase = 'idle'
      let runtime = null
      let notice = ''
      let primary = null

      const isDesktop = () => (runtime ? runtime.desktop !== false : true)
      const blocked = () => phase !== 'idle' || !isDesktop()

      function line(tag, className, text) {
        const node = doc.createElement(tag)
        if (className) node.className = className
        if (text !== undefined) node.textContent = text
        popover.appendChild(node)
        return node
      }

      function render() {
        popover.textContent = ''
        line('h2', '', t('title'))
        line('p', '', t('body'))
        line('p', 'dsh-power-warn', t('warn'))
        if (!isDesktop()) line('p', 'dsh-power-notice', t('webOnly'))
        if (notice) {
          const node = line('p', 'dsh-power-notice', notice)
          node.setAttribute('role', 'status')
        }
        if (phase === 'sending') {
          const node = line('p', 'dsh-power-muted', t('sending'))
          node.setAttribute('role', 'status')
        }
        if (runtime && runtime.pending) line('p', 'dsh-power-muted', t('pendingHint'))
        if (runtime && typeof runtime.logFile === 'string' && runtime.logFile !== '') {
          const node = line('p', 'dsh-power-log', `${t('logHint')} · ${runtime.logFile}`)
          node.title = runtime.logFile
        }

        const actions = line('div', 'dsh-power-actions')
        const make = (label, className, onClick) => {
          const button = doc.createElement('button')
          button.type = 'button'
          button.textContent = label
          if (className) button.className = className
          button.disabled = blocked()
          button.addEventListener('click', onClick)
          actions.appendChild(button)
          return button
        }
        primary = make(t('restart'), 'dsh-power-danger', () => { void send('restart') })
        make(t('quit'), '', () => { void send('quit') })
        const cancel = make(t('cancel'), '', () => close(true))
        cancel.disabled = false
        if (open) place()
      }

      function place() {
        const rect = trigger.getBoundingClientRect()
        popover.style.left = `${Math.round(rect.left)}px`
        popover.style.bottom = `${Math.round(Math.max(8, window.innerHeight - rect.top + 8))}px`
        // A transformed ancestor turns `position: fixed` into a local box; nudge once by the measured delta.
        const box = popover.getBoundingClientRect()
        const dx = Math.round(Math.min(Math.max(8, rect.left), window.innerWidth - box.width - 8) - box.left)
        const dy = Math.round(rect.top - box.height - 8 - box.top)
        if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
          const currentLeft = Number.parseFloat(popover.style.left) || 0
          const currentBottom = Number.parseFloat(popover.style.bottom) || 0
          popover.style.left = `${currentLeft + dx}px`
          popover.style.bottom = `${currentBottom - dy}px`
        }
      }

      async function refreshRuntime() {
        try {
          const result = await connection.rpc.call(RPC.path, RPC.method, { action: 'status' })
          if (!alive) return
          runtime = result && result.ok && result.value ? result.value : null
        } catch {
          if (!alive) return
          runtime = null
        }
        render()
      }

      async function send(action) {
        if (phase !== 'idle') return
        phase = 'sending'
        notice = ''
        render()
        try {
          const result = await connection.rpc.call(RPC.path, RPC.method, { action })
          if (!alive) return
          if (!result || !result.ok) throw new Error('request_failed')
          const value = result.value
          if (!value || value.ok !== true) {
            const code = value && typeof value.code === 'string' ? value.code : 'request_failed'
            phase = 'idle'
            notice = t(`errors.${code}`)
          } else {
            phase = 'sent'
            notice = action === 'quit' ? t('quitSent') : t('restartSent')
          }
        } catch {
          if (!alive) return
          phase = 'idle'
          notice = t('errors.request_failed')
        }
        render()
      }

      function setOpen(next) {
        if (open === next) return
        open = next
        trigger.setAttribute('aria-expanded', next ? 'true' : 'false')
        popover.hidden = !next
        if (next) {
          phase = 'idle'
          notice = ''
          render()
          place()
          primary?.focus()
          void refreshRuntime()
        }
      }

      const close = restoreFocus => {
        if (!open) return
        setOpen(false)
        if (restoreFocus) trigger.focus()
      }

      const onClick = () => setOpen(!open)
      const onKey = event => {
        if (!open) return
        if (event.key === 'Escape') {
          event.stopPropagation()
          close(true)
        }
      }
      const onPointer = event => {
        if (!open) return
        if (!host.contains(event.target)) close(false)
      }
      const onLayout = () => close(false)

      trigger.addEventListener('click', onClick)
      doc.addEventListener('keydown', onKey, true)
      doc.addEventListener('pointerdown', onPointer, true)
      window.addEventListener('resize', onLayout)
      window.addEventListener('scroll', onLayout, true)

      // The pill owner decides the DOM order (phone first, monitor last) and
      // re-applies it on every mutation, so this only guarantees membership and
      // leaves the position alone; `order:-1` in the stylesheet moves the button
      // to the visual front of the pill.
      function syncRail() {
        const parent = host.parentNode
        if (!parent) return
        let width = 0
        for (const child of Array.from(parent.children)) {
          if (child === host) continue
          width = Math.max(width, child.getBoundingClientRect().width)
        }
        host.dataset.rail = width >= 32 ? 'true' : 'false'
      }

      function attach() {
        if (!alive) return
        const group = doc.querySelector(GROUP_SELECTOR)
        if (group) {
          if (host.parentNode !== group) group.appendChild(host)
          host.hidden = false
          host.dataset.embedded = 'pill'
          syncRail()
          return
        }
        const anchor = doc.querySelector(ROW_ANCHOR)
        const row = anchor ? anchor.parentElement : null
        const target = row || doc.querySelector(SEAT_SELECTOR)
        if (target) {
          if (host.parentNode !== target) target.appendChild(host)
          host.hidden = false
          host.dataset.embedded = 'row'
          return
        }
        host.hidden = true
      }

      let scheduled = false
      const schedule = () => {
        if (scheduled || !alive) return
        scheduled = true
        requestAnimationFrame(() => {
          scheduled = false
          attach()
        })
      }
      const observer = new MutationObserver(schedule)
      observer.observe(document.body, { childList: true, subtree: true })
      const timer = window.setInterval(attach, 2000)

      attach()

      return () => {
        alive = false
        window.clearInterval(timer)
        observer.disconnect()
        trigger.removeEventListener('click', onClick)
        doc.removeEventListener('keydown', onKey, true)
        doc.removeEventListener('pointerdown', onPointer, true)
        window.removeEventListener('resize', onLayout)
        window.removeEventListener('scroll', onLayout, true)
        host.remove()
      }
    }

    return {
      inject: ['connection', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, {
          zh: flatten(dictionaries.zh), en: flatten(dictionaries.en),
        }), 'Power button locales')
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.plugin = NS
          style.textContent = STYLE
          document.head.appendChild(style)
          return () => style.remove()
        }, 'Power button styles')
        const t = ctx.locale.bind(NS)
        ctx.effect(() => mountPowerDock({ connection: ctx.connection, t }), 'Power button dock')
      },
    }
  },
})
