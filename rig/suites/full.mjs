// The complete look, as `install.sh --full` installs it: Monograph built with
// its add-ons and every companion desktop plugin of extras/, tool feed off, in
// a folder that is not a git repository. The other suites run the plain build
// inside a checkout, so a clash with an add-on, or a pane that is only
// complete in a repository, shows only here.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { check, setWindow, shot, sleep, state, type } from '../harness.mjs'

const REPO = path.resolve(import.meta.dirname, '..', '..')
const DIFF = '[data-slot="review-pane"]'

export const checks = [
  ['f1', 'Terminal in the right column: row, letter and shortcut open and close it; alone it fills the column; Files does not break it'],
  ['f6', 'Diff brings back the column Files left: no blank Terminal with it, and Terminal opens under it'],
  ['f2', 'Terminal under the chat: row, letter and shortcut open and close it'],
  ['f3', 'Diff in a folder that is no repository: row, letter and shortcut open it; row, × and shortcut close it'],
  ['f4', 'Diff without a folder (terminal under the chat): row off, the shortcut shows nothing, and works again in a chat with one'],
  ['f5', 'The same with the terminal in the right column']
]

export const config = 'display:\n  tool_progress: false\n'

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mg-plain-'))

process.on('exit', () => fs.rmSync(folder, { force: true, recursive: true }))

export function seed({ sandbox }) {
  const plugins = path.join(sandbox.hermesHome, 'desktop-plugins')
  const stage = fs.mkdtempSync(path.join(sandbox.root, 'mg-full-'))

  fs.cpSync(path.join(REPO, 'extras', 'desktop-plugins'), plugins, { recursive: true })
  fs.writeFileSync(path.join(folder, 'note.txt'), 'A plain folder.\n')
  fs.appendFileSync(path.join(sandbox.hermesHome, 'config.yaml'), `\nterminal:\n  cwd: ${folder}\n`)

  for (const part of ['src', 'build.mjs', 'package.json']) {
    fs.cpSync(path.join(REPO, part), path.join(stage, part), { recursive: true })
  }

  fs.writeFileSync(path.join(stage, 'config.local.json'), '{ "addons": ["bots", "owner-rows"] }\n')

  const built = spawnSync(process.execPath, ['build.mjs'], { cwd: stage, encoding: 'utf8', env: { ...process.env, HERMES_HOME: sandbox.hermesHome } })

  if (built.status !== 0) {
    throw new Error(`the full build failed: ${built.stderr || built.stdout}`)
  }

  fs.copyFileSync(path.join(stage, 'dist', 'plugin.js'), path.join(plugins, 'monograph', 'plugin.js'))
}

const group = (id, ...panes) => ({ active: panes[0], id, panes, type: 'group' })
const split = (id, orientation, weights, ...children) => ({ children, id, orientation, type: 'split', weights })
const sessions = group('grp-sessions', 'sessions', 'hermes-bots:pane')
const main = group('grp-main', 'workspace')
const right = [group('grp-review', 'review'), group('grp-files', 'files')]

// The two places a terminal usually stands: Hermes' own (the right column,
// under Diff and Files) and dragged under the chat.
const LAYOUTS = {
  column: split('spl-root', 'row', [1, 4, 1.25], sessions, main, split('spl-right', 'column', [1.6, 1], split('spl-rail', 'row', [1, 1.2], ...right), group('grp-terminal', 'terminal'))),
  under: split('spl-root', 'row', [1, 4, 0.6, 0.7], sessions, split('spl-chat', 'column', [0.62, 0.38], main, group('grp-terminal', 'terminal')), ...right)
}

async function layout(name) {
  await state.page.evaluate(tree => {
    localStorage.setItem('hermes.desktop.layoutTree.v2', JSON.stringify(tree))
    localStorage.setItem('hermes.desktop.reviewOpen', 'false')
    localStorage.setItem('hermes.desktop.terminalTakeover', 'false')
  }, LAYOUTS[name])
  await state.page.reload()
  await state.page.locator('.mg-surfaces-hit').first().waitFor({ state: 'visible', timeout: 20_000 })
  await sleep(2500)
}

// What a person can see: a terminal or a Diff counts when it is the thing
// drawn at its own middle.
const seen = () =>
  state.page.evaluate(diff => {
    const box = selector => {
      for (const node of document.querySelectorAll(selector)) {
        const b = node.getBoundingClientRect()
        const top = b.width > 4 && b.height > 4 ? document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) : null

        if (top && node.contains(top)) {
          return { h: Math.round(b.height), w: Math.round(b.width) }
        }
      }

      return null
    }

    const chat = [...document.querySelectorAll('[data-chat-surface]')].find(node => node.getBoundingClientRect().width > 0)

    return {
      chat: Math.round(chat?.getBoundingClientRect().width ?? 0),
      closers: [...document.querySelectorAll(`${diff} button`)].filter(node => node.checkVisibility() && /^close/i.test(node.getAttribute('aria-label') ?? '')).map(node => node.getAttribute('aria-label')),
      diff: box(diff),
      files: box('[data-tree-group="grp-files"]'),
      // Terminal's zone, blank or not: taller than its folded title.
      slot: [...document.querySelectorAll('[data-tree-split] > div > [data-tree-group="grp-terminal"]')].some(node => node.checkVisibility() && node.getBoundingClientRect().height > 70),
      terminal: box('.xterm'),
      typing: Boolean(document.activeElement?.closest?.('[data-terminal]'))
    }
  }, DIFF)

const openMenu = async () => {
  await state.page.locator('[data-tour="mg-surfaces"] .mg-surfaces-hit').first().click({ timeout: 5000 })
  await state.page.locator('.mg-surfaces-menu').waitFor({ state: 'visible', timeout: 3000 })
}

const row = label => state.page.locator('.mg-surfaces-menu .mg-surface-row', { hasText: label }).first()
const byRow = label => async () => {
  await openMenu()
  await row(label).click({ timeout: 5000 })
}
const byLetter = letter => async () => {
  await openMenu()
  await state.page.keyboard.press(letter)
}
const byKeys = keys => () => state.page.keyboard.press(keys)

const step = async (entry, name, act) => {
  await act()
  await sleep(1100)

  return (entry.evidence[name] = await seen())
}

const TERMINAL = { letter: byLetter('t'), row: byRow('Terminal'), shortcut: byKeys('Control+Backquote') }
const REVIEW = { letter: byLetter('d'), row: byRow('Diff'), shortcut: byKeys('Meta+g') }

async function terminal(entry, must) {
  for (const [way, act] of Object.entries(TERMINAL)) {
    const open = await step(entry, `${way} opens`, act)

    await shot(entry, `${entry.id ?? 'terminal'}-${way}`)
    must(open.terminal, `${way}: no terminal on screen`)
    must(open.typing, `${way}: the terminal does not have the keyboard`)
    must(!(await step(entry, `${way} closes`, act)).terminal, `${way}: the terminal is still on screen`)
  }
}

export async function run() {
  const { page } = state

  await setWindow({ height: 900, width: 1462 })
  await type('A session in a plain folder, MGF_ONE.', 'Enter')
  await sleep(4000)

  const chat = await page.evaluate(() => location.hash)

  const goto = async hash => {
    await page.evaluate(next => { location.hash = next }, hash)
    await sleep(1500)
  }

  await check('f1', async (entry, must) => {
    await layout('column')
    await terminal(entry, must)
    must(entry.evidence['row opens'].terminal?.h > 600, `alone in its column the terminal is ${entry.evidence['row opens'].terminal?.h}px high of 900`)

    // Files unfolds the column Terminal is parked in. It must not leave a blank
    // Terminal behind, and Terminal must still open, under Files.
    for (const [way, act] of [['row', byRow('Files')], ['shortcut', byKeys('Meta+j')]]) {
      const files = await step(entry, `Files by ${way}`, act)

      await shot(entry, `f1-files-${way}`)
      must(files.files && !files.slot, `Files by ${way}: ${files.files ? 'a blank Terminal came with it' : 'no Files on screen'}`)

      for (const [name, press] of Object.entries(TERMINAL)) {
        const open = await step(entry, `Files by ${way}, Terminal by ${name}`, press)

        must(open.files && open.terminal && open.typing, `Files by ${way}, Terminal by ${name}: not both on screen, or no keyboard`)
        must(!(await step(entry, `Files by ${way}, Terminal by ${name} closes`, press)).slot, `Files by ${way}, Terminal by ${name}: still on screen`)
      }

      await shot(entry, `f1-files-${way}-end`)
      must(!(await step(entry, `Files by ${way} closes`, act)).files, `Files by ${way}: still on screen`)
    }
  })

  await check('f6', async (entry, must) => {
    await layout('column')
    // Leaves the column away with Files closed in it, then Diff brings it back.
    await step(entry, 'Files opens', byRow('Files'))
    await step(entry, 'Files closes', byRow('Files'))

    const diff = await step(entry, 'Diff opens', REVIEW.shortcut)

    await shot(entry, 'f6-diff')
    must(diff.diff && !diff.slot && !diff.files, 'Diff did not come up alone')

    const both = await step(entry, 'Terminal under Diff', TERMINAL.row)

    must(both.diff && both.terminal && both.typing, 'Diff and Terminal are not both on screen')
    await shot(entry, 'f6-both')
    must(!(await step(entry, 'Diff closes', REVIEW.shortcut)).diff, 'Diff is still on screen')
    must(entry.evidence['Diff closes'].terminal, 'Terminal went away with Diff')
    must(!(await step(entry, 'Terminal closes', TERMINAL.shortcut)).terminal, 'Terminal is still on screen')
  })

  await check('f2', async (entry, must) => {
    await layout('under')
    await terminal(entry, must)
  })

  await check('f3', async (entry, must) => {
    for (const [way, act] of Object.entries(REVIEW)) {
      const open = await step(entry, `${way} opens`, act)

      must(open.diff, `${way}: no Diff on screen`)
      must(open.closers.length === 1, `${way}: ${open.closers.length} close buttons in Diff (${open.closers.join(', ')})`)
      await shot(entry, `f3-${way}`)

      const close = way === 'letter' ? () => page.locator(`${DIFF} button[aria-label="${open.closers[0]}"]`).filter({ visible: true }).click() : act

      must(!(await step(entry, `${way === 'letter' ? 'its ×' : way} closes`, close)).diff, `${way}: Diff is still on screen`)
    }
  })

  for (const name of ['under', 'column']) {
    await check(name === 'under' ? 'f4' : 'f5', async (entry, must) => {
      if (name === 'column') {
        await layout(name)
      }

      for (const presses of [1, 2, 3]) {
        // Messaging entered from a chat keeps that chat's folder; at start it has none.
        await goto(presses === 2 ? '#/messaging' : '#/')

        if (presses === 2) {
          await page.reload()
          await sleep(3500)
        }

        const base = (entry.evidence[`${presses}: base`] = await seen())

        await openMenu()
        must((await row('Diff').getAttribute('data-disabled')) !== null, 'the Diff row is on without a folder')
        await page.keyboard.press('Escape')
        await sleep(300)

        for (let i = 1; i <= presses; i += 1) {
          const now = await step(entry, `${presses}: press ${i}`, REVIEW.shortcut)

          must(!now.diff && !now.closers.length, `press ${i} of ${presses}: an empty Diff is on screen`)
          must(now.chat >= base.chat, `press ${i} of ${presses}: the chat went from ${base.chat} to ${now.chat}px`)
        }

        await shot(entry, `${name}-${presses}`)
        await goto(chat)
        must(!(entry.evidence[`${presses}: back`] = await seen()).diff, `after ${presses}: Diff came up by itself`)
        must((await step(entry, `${presses}: opens`, REVIEW.shortcut)).diff, `after ${presses}: the shortcut does not open Diff`)
        must(!(await step(entry, `${presses}: closes`, REVIEW.shortcut)).diff, `after ${presses}: the shortcut does not close Diff`)
      }

    })
  }
}
