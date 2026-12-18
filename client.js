window.__ModuleLoader__.load({
  id: '@hystudio/dsh-lid-awake',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'dsh-lid-awake'
    const ROUTE = '/api/dsh-lid-awake'
    const POLL_MS = 5000
    const NOTICE_MS = 6000

    const zh = {
      action: '合盖继续运行',
      armed: '已开启 · 请合盖',
      closed: '合盖运行中',
      loading: '读取状态…',
      busyOn: '正在开启…',
      busyOff: '正在取消…',
      unsupported: '仅支持 macOS',
      unknown: '状态未知',
      errorShort: '合盖设置失败',
      restoredShort: '已恢复合盖睡眠',
      cancelledShort: '已取消 · 未更改',
      cancelledDoneShort: '已取消 · 已恢复睡眠',
      restoreFailedShort: '合盖运行异常 · 点此关闭',
      armedErrorShort: '读取盖子状态失败',
      hintIdle: '点一下开启一次“合盖继续运行”：合上 MacBook 盖子后 DSH 继续工作；下次打开盖子会自动恢复正常合盖睡眠。首次使用会要求管理员验证。',
      hintArmed: '已开启一次合盖运行，现在可以合上盖子。若改变主意，点击取消。',
      hintClosed: '已检测到合盖，DSH 继续运行；再次打开盖子会自动恢复合盖睡眠。',
      hintBusy: '请完成 macOS 的管理员验证，或等待设置完成。',
      hintLoading: '正在读取系统的合盖睡眠设置。',
      hintUnknown: '暂时读不到系统睡眠设置，稍后会自动重试。',
      hintUnsupported: '合盖继续运行只支持 macOS。',
      hintRestored: '检测到盖子重新打开，已自动恢复为默认的合盖睡眠。',
      toastArmed: '已开启：现在可以合上盖子了。',
      toastCancelled: '已取消：已恢复默认合盖睡眠。',
      cancelled: '已取消管理员验证，睡眠设置没有改变。',
      errorDetail: '设置失败：{message}',
      stillArmed: '当前仍处于合盖继续运行状态。',
      stillIdle: '当前仍是关闭状态。',
    }
    const en = {
      action: 'Lid awake (one shot)',
      armed: 'Armed · close lid now',
      closed: 'Lid awake: on',
      loading: 'Checking lid sleep…',
      busyOn: 'Arming…',
      busyOff: 'Cancelling…',
      unsupported: 'macOS only',
      unknown: 'Lid awake state unknown',
      errorShort: 'Lid setting failed',
      restoredShort: 'Lid sleep restored',
      cancelledShort: 'Cancelled · unchanged',
      cancelledDoneShort: 'Cancelled · sleep restored',
      restoreFailedShort: 'Lid-awake error · click to turn off',
      armedErrorShort: 'Lid state read failed',
      hintIdle: 'Click once to keep this Mac running after you close the lid. The next time you open the lid, it automatically restores normal lid sleep. The first use asks for administrator approval.',
      hintArmed: 'One lid-awake shot is armed. Close the lid now. Click to cancel if you change your mind.',
      hintClosed: 'Lid close detected; DSH keeps running. Opening the lid again will automatically restore lid sleep.',
      hintBusy: 'Finish the macOS administrator prompt, or wait for the setting to complete.',
      hintLoading: 'Reading the macOS lid-sleep setting.',
      hintUnknown: 'Could not read the macOS lid-sleep setting yet. It will retry automatically.',
      hintUnsupported: 'Lid-closed awake is only available on macOS.',
      hintRestored: 'The lid was opened again; normal lid sleep has been restored automatically.',
      toastArmed: 'Armed: you can close the lid now.',
      toastCancelled: 'Cancelled: the one-shot lid awake is off.',
      cancelled: 'Administrator approval was cancelled. The sleep setting did not change.',
      errorDetail: 'Could not change the setting: {message}',
      stillArmed: 'The lid-awake shot is still armed.',
      stillIdle: 'The lid-awake shot is still off.',
    }

    async function post(path, body) {
      const response = await fetch(ROUTE + '/' + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
        cache: 'no-store',
      })
      let payload = null
      try { payload = await response.json() } catch { /* handled below */ }
      if (payload === null || typeof payload !== 'object' || payload.ok !== true) {
        const failure = new Error(payload?.error?.message ?? ('HTTP ' + response.status))
        failure.code = typeof payload?.error?.code === 'string' ? payload.error.code : 'request-failed'
        throw failure
      }
      return payload.value
    }

    function LidIcon() {
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: 14,
          height: 14,
          'aria-hidden': 'true',
          focusable: 'false',
          style: { display: 'block', flex: 'none' },
        },
        h('rect', {
          x: 4, y: 5, width: 16, height: 10, rx: 2,
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.7,
        }),
        h('path', {
          d: 'M2.5 18.5h19', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.7, strokeLinecap: 'round',
        }),
      )
    }

    const visuallyHidden = {
      position: 'absolute', width: '1px', height: '1px', margin: '-1px', padding: 0,
      border: 0, overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap',
    }
    const useLayoutEffect = React.useLayoutEffect ?? React.useEffect

    /** Flat list of the dock's real flex items (skipping display:contents wrappers). */
    function collectFlexItems(node, out = []) {
      for (const child of node.children) {
        const cs = window.getComputedStyle(child)
        if (cs.display === 'contents') collectFlexItems(child, out)
        else if (cs.display !== 'none' && cs.position !== 'absolute') out.push(child)
      }
      return out
    }

    function LidAwakeButton({ t }) {
      const [phase, setPhase] = React.useState(null)
      const [supported, setSupported] = React.useState(true)
      const [loadFailed, setLoadFailed] = React.useState(false)
      const [pending, setPending] = React.useState(null)
      const [hovered, setHovered] = React.useState(false)
      const [notice, setNotice] = React.useState(null)
      const [hostError, setHostError] = React.useState(null)
      const [compact, setCompact] = React.useState(false)
      const mounted = React.useRef(true)
      const mutating = React.useRef(false)
      const previousPhase = React.useRef(null)
      const rootRef = React.useRef(null)

      React.useEffect(() => {
        mounted.current = true
        return () => { mounted.current = false }
      }, [])

      React.useEffect(() => {
        let stopped = false

        function applySnapshot(value) {
          const next = value.phase === 'armed' || value.phase === 'closed' ? value.phase : 'idle'
          const previous = previousPhase.current
          previousPhase.current = next
          setPhase(next)
          setSupported(value.supported !== false)
          setLoadFailed(false)
          setHostError(typeof value.lastError === 'string' && value.lastError ? value.lastError : null)
          if (previous !== null && previous !== 'idle' && next === 'idle' && value.lastResetReason === 'lid-opened') {
            setNotice({ tone: 'success', label: t('restoredShort'), detail: t('hintRestored') })
          }
        }

        async function refresh() {
          if (mutating.current) return
          try {
            const value = await post('status', {})
            if (stopped || mutating.current) return
            applySnapshot(value)
          } catch {
            if (stopped) return
            setLoadFailed(true)
          }
        }

        void refresh()
        const timer = setInterval(refresh, POLL_MS)
        const onWake = () => { void refresh() }
        window.addEventListener('focus', onWake)
        document.addEventListener('visibilitychange', onWake)
        return () => {
          stopped = true
          clearInterval(timer)
          window.removeEventListener('focus', onWake)
          document.removeEventListener('visibilitychange', onWake)
        }
      }, [])

      React.useEffect(() => {
        if (notice === null) return undefined
        const timer = setTimeout(() => setNotice(null), NOTICE_MS)
        return () => clearTimeout(timer)
      }, [notice])

      const onToggle = async () => {
        if (pending !== null || phase === null || !supported || loadFailed) return
        const isArmed = phase !== 'idle'
        const target = isArmed ? 'cancel' : 'arm'
        setPending(target)
        setNotice(null)
        mutating.current = true
        try {
          const value = await post('set', { armed: target === 'arm' })
          if (!mounted.current) return
          const next = value.phase === 'armed' || value.phase === 'closed' ? value.phase : 'idle'
          previousPhase.current = next
          setPhase(next)
          setSupported(value.supported !== false)
          setLoadFailed(false)
          setHostError(typeof value.lastError === 'string' && value.lastError ? value.lastError : null)
          setNotice(target === 'arm'
            ? { tone: 'success', label: t('armed'), detail: t('toastArmed') }
            : { tone: 'success', label: t('cancelledDoneShort'), detail: t('toastCancelled') })
        } catch (error) {
          if (!mounted.current) return
          const code = error instanceof Error ? error.code : undefined
          const message = error instanceof Error ? error.message : String(error)
          const cancelled = code === 'cancelled'
          setNotice({
            tone: cancelled ? 'info' : 'error',
            label: cancelled ? t('cancelledShort') : t('errorShort'),
            detail: cancelled
              ? t('cancelled')
              : t('errorDetail', { message }) + ' ' + (isArmed ? t('stillArmed') : t('stillIdle')),
          })
        } finally {
          mutating.current = false
          if (mounted.current) setPending(null)
        }
      }

      const busy = pending !== null
      const disabled = busy || !supported || loadFailed || phase === null
      const errorLook = !busy && notice?.tone === 'error'
      const hostErrorLook = !busy && notice === null && hostError !== null && phase !== null && phase !== 'idle'
      const activeLook = !busy && phase !== null && phase !== 'idle' && !hostErrorLook && (notice === null || notice.tone === 'success')

      let label
      let explanation
      if (busy) {
        label = pending === 'arm' ? t('busyOn') : t('busyOff')
        explanation = t('hintBusy')
      } else if (notice !== null) {
        label = notice.label
        explanation = notice.detail
      } else if (!supported) {
        label = t('unsupported')
        explanation = t('hintUnsupported')
      } else if (loadFailed) {
        label = t('unknown')
        explanation = t('hintUnknown')
      } else if (phase === null) {
        label = t('loading')
        explanation = t('hintLoading')
      } else if (hostErrorLook) {
        label = phase === 'closed' ? t('restoreFailedShort') : t('armedErrorShort')
        explanation = hostError
      } else if (phase === 'armed') {
        label = t('armed')
        explanation = t('hintArmed')
      } else if (phase === 'closed') {
        label = t('closed')
        explanation = t('hintClosed')
      } else {
        label = t('action')
        explanation = t('hintIdle')
      }

      const state = busy ? 'busy' : errorLook || hostErrorLook ? 'error' : !supported ? 'unsupported' : loadFailed ? 'unknown' : phase === null ? 'loading' : phase
      const color = errorLook || hostErrorLook
        ? 'var(--dsw-alias-state-error-primary)'
        : activeLook
          ? 'var(--dsw-alias-state-success-primary)'
          : hovered ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-label-tertiary)'

      // The composer dock is one flex row. When the conversation column is
      // narrow (sidebars open), the label must not push into the context
      // meter/quota: below ~96px of room use the icon-only button, while the
      // wider states ellipsize like the built-in stats pills.
      useLayoutEffect(() => {
        const el = rootRef.current
        if (!el || typeof ResizeObserver === 'undefined') return undefined
        const dock = el.closest('[data-composer-dock]')
        if (!dock) return undefined
        // .dock itself is shrink-to-fit (centered in the composer column), so
        // its width follows the label — measure the full-width column instead.
        const frame = dock.parentElement
        if (!frame) return undefined
        const measure = () => {
          const gap = parseFloat(window.getComputedStyle(dock).columnGap) || 0
          const frameStyle = window.getComputedStyle(frame)
          const width = frame.clientWidth - (parseFloat(frameStyle.paddingLeft) || 0) - (parseFloat(frameStyle.paddingRight) || 0)
          const items = collectFlexItems(dock).filter((item) => item.getBoundingClientRect().width > 0)
          const others = items.filter((item) => item !== el && !item.contains(el) && !el.contains(item))
          const used = others.reduce((sum, item) => sum + item.getBoundingClientRect().width, 0)
          const available = width - used - gap * Math.max(0, items.length - 1)
          setCompact(available < 96)
        }
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(frame)
        observer.observe(dock)
        for (const item of collectFlexItems(dock)) observer.observe(item)
        window.addEventListener('resize', measure)
        return () => {
          observer.disconnect()
          window.removeEventListener('resize', measure)
        }
      }, [label])

      return h(
        'span',
        {
          ref: rootRef,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            minWidth: 0,
            maxWidth: '100%',
            flex: compact ? '0 0 auto' : '0 1 auto',
            fontSize: 'calc(var(--dsh-content-font-size-secondary, 13px) - 1px)',
            lineHeight: 'calc(20px + var(--dsh-content-font-delta-secondary, 0px))',
          },
        },
        h(
          'button',
          {
            type: 'button',
            title: explanation,
            'aria-label': t('action'),
            'aria-pressed': phase !== null && phase !== 'idle' ? 'true' : 'false',
            'aria-busy': busy ? 'true' : undefined,
            'data-lid-awake-state': state,
            disabled,
            onMouseEnter: () => setHovered(true),
            onMouseLeave: () => setHovered(false),
            onClick: onToggle,
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: compact ? 0 : '6px',
              boxSizing: 'border-box',
              minWidth: 0,
              maxWidth: '100%',
              overflow: 'hidden',
              padding: compact ? '1px 4px' : '1px 8px',
              border: 'none',
              borderRadius: 'var(--dsw-radius-sm)',
              background: hovered ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
              color,
              font: 'inherit',
              fontVariantNumeric: 'tabular-nums',
              lineHeight: 'inherit',
              whiteSpace: 'nowrap',
              cursor: busy ? 'progress' : (disabled ? 'default' : 'pointer'),
            },
          },
          h(LidIcon),
          !compact && h('span', {
            style: {
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            },
          }, label),
        ),
        notice !== null &&
          h(
            'span',
            {
              role: notice.tone === 'error' ? 'alert' : 'status',
              'aria-live': notice.tone === 'error' ? 'assertive' : 'polite',
              style: visuallyHidden,
            },
            notice.detail,
          ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-lid-awake: dictionaries')
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'lid-awake',
          order: 50,
          locale: NS,
        }, LidAwakeButton))
      },
    }
  },
})
