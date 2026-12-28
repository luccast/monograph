// ── Terminal and Diff: never stuck ──────────────────────────────────────────
// Hermes 1.1.1 keeps "is it open" (a store) and "is it on screen" (the layout)
// apart, and its toggles ask only the layout: a pane on screen is closed by
// writing "closed" to the store. When the store reads closed already, that
// changes nothing, and the row, the shortcut and every other toggle are dead
// until Hermes restarts. Two everyday ways into that state:
//
// Terminal: closed, it waits folded in the right column. Opening Files unfolds
//   the whole column, Terminal's zone with it, but the store stays closed: the
//   zone is blank, and nothing opens or closes it. (Diff can do the same.)
//   Hermes' own toggles put it right in this order: column away, Terminal open
//   (which sets the store), Files back, Terminal closed. All in one task, so
//   nothing is drawn in between.
//
// Diff: it shows while "open AND the chat has a folder". Without a folder (a
//   new session, Messaging at start) ⌘G forces it on screen anyway, with no
//   header and so no ×, and nothing hides it again. There is no diff to show
//   there, so its column is kept out of sight and a notice says why; once a
//   chat with a folder is in front it is closed for real.
const RIGHT_ACTION = 'view.toggleRightSidebar'
const DIFF_ACTION = 'view.toggleReview'
const DIFF_PANE = '[data-slot="review-pane"]'
const TERMINAL_STORE = 'hermes.desktop.terminalTakeover'

// The pane's own column, or the outermost one that holds nothing else on
// screen (a folded Terminal does not count).
function columnOf(pane) {
  const standing = track => track.style.display !== 'none' && !track.style.flex.startsWith('0 0 ')
  let track = pane.closest('[data-tree-group]')?.parentElement ?? null

  while (track) {
    const split = track.parentElement
    const outer = split?.parentElement

    if (!split?.matches('[data-tree-split]') || !outer?.parentElement?.matches('[data-tree-split]')) {
      break
    }

    if ([...split.children].some(other => other !== track && standing(other))) {
      break
    }

    track = outer
  }

  return track
}

MODULES.push({
  id: 'panes',
  start(ctx) {
    const cwd = sdk.host?.state?.cwd
    const diff = sdk.host?.paneVisibility?.('review')
    const terminal = sdk.host?.paneVisibility?.('terminal')
    const files = sdk.host?.paneVisibility?.('files')

    if (!cwd?.listen || !diff?.listen || !terminal?.listen || !files?.listen || typeof sdk.host.revealPane !== 'function' || typeof ctx.runAction !== 'function') {
      return () => undefined
    }

    const timers = { diff: 0, files: 0, terminal: 0 }
    let resetting = false
    // Files came on screen just now (not: was there already).
    let filesOpened = false
    let stray = false
    let hidden = null
    let frame = 0

    // Each check runs in its own task: after Hermes' listeners are done with
    // the change that asked for it.
    const later = (name, run) => {
      if (!resetting) {
        window.clearTimeout(timers[name])
        timers[name] = window.setTimeout(run, 0)
      }
    }

    // ── Terminal ──
    const checkTerminal = () => {
      const combo = shortcutFor('view.showTerminal', 'ctrl+`')

      if (!terminal.get() || !combo || window.localStorage.getItem(TERMINAL_STORE) !== 'false') {
        return
      }

      const wanted = files.get()
      const closing = wanted && !filesOpened

      resetting = true

      try {
        // Hermes' ⌘J unfolds what is folded in the column first, and takes the
        // column away on the press after that.
        for (let press = 0; press < 3 && terminal.get(); press += 1) {
          ctx.runAction(RIGHT_ACTION)
        }

        // ⌘J with Files on screen meant "close": the column is gone, done.
        if (closing || terminal.get()) {
          return
        }

        pressShortcut(combo)

        if (wanted) {
          ctx.runAction(RIGHT_ACTION)
        }

        if (terminal.get()) {
          pressShortcut(combo)
        }
      } finally {
        resetting = false
      }
    }

    // ── Diff ──
    const show = () => {
      hidden?.removeAttribute('data-mg-no-diff')
      hidden = null
    }

    const hide = () => {
      frame = 0

      const pane = stray && diff.get() ? document.querySelector(DIFF_PANE) : null
      const column = pane ? columnOf(pane) : null

      if (pane && column !== hidden) {
        show()
        hidden = column
        hidden?.setAttribute('data-mg-no-diff', '')
      }
    }

    const soon = () => {
      frame ||= window.requestAnimationFrame(hide)
    }

    // Watches only while a stray Diff is up: it mounts late, and Hermes may
    // draw it anew when the layout changes.
    const observer = new MutationObserver(soon)

    // ⌘G was pressed twice without a folder: the store reads closed. A pane of
    // ours takes the front of Diff's zone, so that Hermes' toggle opens Diff
    // (which sets the store) and the next one closes it.
    const resetDiff = () => {
      const drop = ctx.register({
        area: 'panes',
        data: { dock: { enforce: true, pane: 'review', pos: 'center' }, placement: 'right', uncloseable: true },
        id: 'diff-reset',
        render: () => null,
        title: 'Diff'
      })

      sdk.host.revealPane(`${ID}:diff-reset`)

      if (!diff.get()) {
        ctx.runAction(DIFF_ACTION)
        ctx.runAction(DIFF_ACTION)
      }

      if (typeof drop === 'function') {
        drop()
      }
    }

    const checkDiff = () => {
      const folder = Boolean(String(cwd.get() ?? '').trim())

      if (!stray && diff.get() && !folder) {
        stray = true
        observer.observe(document.body, { childList: true, subtree: true })
        soon()
        sdk.host.notify?.({ durationMs: 4000, id: 'monograph-diff-folder', kind: 'info', message: 'Diff needs a chat that works in a folder.' })
      } else if (stray && folder) {
        if (diff.get()) {
          ctx.runAction(DIFF_ACTION)
        }

        if (diff.get()) {
          resetDiff()
        }

        stray = false
        observer.disconnect()
        show()
      }
    }

    const askDiff = () => later('diff', checkDiff)
    const askTerminal = () => later('terminal', checkTerminal)

    const seeFiles = () => {
      soon()

      if (!resetting) {
        filesOpened = files.get()
        window.clearTimeout(timers.files)
        timers.files = window.setTimeout(() => {
          filesOpened = false
        }, 50)
      }
    }

    // A pane opened or closed beside a stray Diff changes which column is empty.
    const off = [cwd.listen(askDiff), diff.listen(askDiff), terminal.listen(askTerminal), terminal.listen(soon), files.listen(seeFiles)]

    askDiff()
    askTerminal()

    return () => {
      off.forEach(stop => typeof stop === 'function' && stop())
      observer.disconnect()
      Object.values(timers).forEach(timer => window.clearTimeout(timer))
      window.cancelAnimationFrame(frame)
      show()
    }
  }
})
