window.__ModuleLoader__.load({
  id: '@local/dsh-lid-awake',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'dsh-lid-awake'
    const ROUTE = '/api/dsh-lid-awake'
    const POLL_MS = 5000
    const NOTICE_MS = 6000

    const zh = {
      action: '合盖继续运行',
      active: '合盖运行中',
      loading: '读取状态…',
      busyOn: '正在开启…',
      busyOff: '正在关闭…',
      unsupported: '仅支持 macOS',
      unknown: '状态未知',
      errorShort: '合盖设置失败',
      hintOff: '点击开启“合盖继续运行”：合上 MacBook 盖子后，屏幕可以熄灭，但系统不睡眠，DSH 继续工作。首次开启会要求管理员验证。用完后请再点一下关闭；开启时会耗电并可能发热。',
      hintOn: '合盖继续运行已开启（会耗电、可能发热）。用完请点这里关闭；退出 DSH 不会自动关闭它。',
      hintBusy: '请完成 macOS 的管理员验证，或等待设置完成。',
      hintLoading: '正在读取系统的合盖睡眠设置。',
      hintUnknown: '暂时读不到系统睡眠设置，稍后会自动重试。',
      hintUnsupported: '合盖继续运行只支持 macOS。',
      toastOn: '已开启：合盖后 DSH 会继续运行。',
      toastOff: '已关闭：合盖会恢复 macOS 的正常睡眠。',
      cancelled: '已取消管理员验证，睡眠设置没有改变。',
      cancelledShort: '已取消 · 未更改',
      errorDetail: '设置失败：{message}',
      stillOn: '当前仍处于合盖继续运行状态。',
      stillOff: '当前仍是关闭状态。',
    }
    const en = {
      action: 'Lid awake: off',
      active: 'Lid awake: on',
      loading: 'Checking lid sleep…',
      busyOn: 'Enabling…',
      busyOff: 'Disabling…',
      unsupported: 'macOS only',
      unknown: 'Lid awake state unknown',
      errorShort: 'Lid setting failed',
      hintOff: 'Click to keep this Mac running when the lid is closed: the display can turn off while macOS keeps DSH running. The first enable asks for administrator approval. Click again to turn it off; while on it uses battery and can get warm.',
      hintOn: 'Lid-closed awake is on (it uses battery and can get warm). Click to turn it off; exiting DSH does not turn it off.',
      hintBusy: 'Finish the macOS administrator prompt, or wait for the setting to complete.',
      hintLoading: 'Reading the macOS lid-sleep setting.',
      hintUnknown: 'Could not read the macOS lid-sleep setting yet. It will retry automatically.',
      hintUnsupported: 'Lid-closed awake is only available on macOS.',
      toastOn: 'Enabled: DSH keeps running after the lid closes.',
      toastOff: 'Disabled: closing the lid sleeps this Mac again.',
      cancelled: 'Administrator approval was cancelled. The sleep setting did not change.',
      cancelledShort: 'Cancelled · unchanged',
      errorDetail: 'Could not change the setting: {message}',
      stillOn: 'The lid-awake setting is still on.',
      stillOff: 'The lid-awake setting is still off.',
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

    function LidAwakeButton({ t }) {
      const [armed, setArmed] = React.useState(null)
      const [supported, setSupported] = React.useState(true)
      const [loadFailed, setLoadFailed] = React.useState(false)
      const [pending, setPending] = React.useState(null)
      const [hovered, setHovered] = React.useState(false)
      const [notice, setNotice] = React.useState(null)
      const mounted = React.useRef(true)
      const mutating = React.useRef(false)

      React.useEffect(() => {
        mounted.current = true
        return () => { mounted.current = false }
      }, [])

      React.useEffect(() => {
        let stopped = false
        async function refresh() {
          if (mutating.current) return
          try {
            const value = await post('status', {})
            if (stopped || mutating.current) return
            setSupported(value.supported !== false)
            setArmed(value.armed === true)
            setLoadFailed(false)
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
        if (pending !== null || armed === null || !supported || loadFailed) return
        const target = !armed
        setPending(target)
        setNotice(null)
        mutating.current = true
        try {
          const value = await post('set', { armed: target })
          if (!mounted.current) return
          setArmed(value.armed === true)
          setNotice({
            tone: 'success',
            label: value.armed ? t('active') : t('action'),
            detail: value.armed ? t('toastOn') : t('toastOff'),
          })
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
              : t('errorDetail', { message }) + ' ' + (armed ? t('stillOn') : t('stillOff')),
          })
        } finally {
          mutating.current = false
          if (mounted.current) setPending(null)
        }
      }

      const busy = pending !== null
      const disabled = busy || !supported || armed === null || loadFailed
      const errorLook = !busy && notice?.tone === 'error'
      const activeLook = !busy && armed === true && (notice === null || notice.tone === 'success')

      let label
      let explanation
      if (busy) {
        label = pending ? t('busyOn') : t('busyOff')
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
      } else if (armed === null) {
        label = t('loading')
        explanation = t('hintLoading')
      } else if (armed) {
        label = t('active')
        explanation = t('hintOn')
      } else {
        label = t('action')
        explanation = t('hintOff')
      }

      const state = busy ? 'busy' : errorLook ? 'error' : !supported ? 'unsupported' : loadFailed ? 'unknown' : armed === null ? 'loading' : armed ? 'on' : 'off'
      const color = errorLook
        ? 'var(--dsw-alias-state-error-primary)'
        : activeLook
          ? 'var(--dsw-alias-state-success-primary)'
          : hovered ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-label-tertiary)'

      return h(
        'span',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            minWidth: 0,
            maxWidth: '100%',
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
            'aria-pressed': armed === true ? 'true' : 'false',
            'aria-busy': busy ? 'true' : undefined,
            'data-lid-awake-state': state,
            disabled,
            onMouseEnter: () => setHovered(true),
            onMouseLeave: () => setHovered(false),
            onClick: onToggle,
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              boxSizing: 'border-box',
              padding: '1px 8px',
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
          h('span', null, label),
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