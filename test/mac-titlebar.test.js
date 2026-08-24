import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import {
  applyMacTitleBarStyle,
  MAC_TITLEBAR_CSS,
  MAC_TITLEBAR_HEIGHT,
} from '../src/mac-titlebar.js'

const rendererStyles = await readFile(
  new URL('../apps/desktop/renderer/styles.css', import.meta.url),
  'utf8',
)
const mobileStyles = rendererStyles.slice(rendererStyles.indexOf('@media (max-width: 760px)'))

test('macOS title bar sets the shared native inset and uses the renderer surface token', () => {
  assert.match(rendererStyles, /--native-titlebar-inset:\s*0px/u)
  assert.match(rendererStyles, /--surface-canvas:\s*#0b1017/u)
  assert.match(rendererStyles, /html:has\(\.app\[data-theme="light"\]\)/u)
  assert.match(rendererStyles, /html\s*\{[^}]*background:\s*var\(--surface-canvas\)/su)
  assert.match(MAC_TITLEBAR_CSS, /--native-titlebar-inset:/u)
  assert.match(MAC_TITLEBAR_CSS, /var\(--surface-canvas,\s*Canvas\)/)
  assert.match(MAC_TITLEBAR_CSS, new RegExp(`env\\(titlebar-area-height, ${MAC_TITLEBAR_HEIGHT}px\\)`))
})

test('renderer reserves the titlebar inside its border box without adding body scroll range', () => {
  assert.match(rendererStyles, /\*\s*\{[^}]*box-sizing:\s*border-box/su)
  assert.match(
    rendererStyles,
    /\.app\s*\{[^}]*min-height:\s*100dvh;[^}]*padding-top:\s*var\(--native-titlebar-inset\)/su,
  )
  assert.doesNotMatch(MAC_TITLEBAR_CSS, /body\s*\{/u)
  assert.doesNotMatch(MAC_TITLEBAR_CSS, /padding-top/u)
  assert.doesNotMatch(MAC_TITLEBAR_CSS, /overflow:\s*hidden/)
})

test('desktop sticky surfaces remain below the native titlebar inset', () => {
  assert.match(
    rendererStyles,
    /\.sidebar\s*\{[^}]*top:\s*var\(--native-titlebar-inset\);[^}]*height:\s*calc\(100dvh - var\(--native-titlebar-inset\)\)/su,
  )
  assert.match(
    rendererStyles,
    /\.topbar\s*\{[^}]*top:\s*var\(--native-titlebar-inset\)/su,
  )
})

test('mobile fixed surfaces and backdrops include the shared native inset', () => {
  assert.match(
    mobileStyles,
    /\.mobile-header\s*\{[^}]*inset:\s*var\(--native-titlebar-inset\) 0 auto/su,
  )
  assert.match(
    mobileStyles,
    /\.sidebar\[data-mobile\]\s*\{[^}]*inset:\s*calc\(var\(--native-titlebar-inset\) \+ var\(--mobile-header-height\)\)/su,
  )
  assert.match(
    mobileStyles,
    /\.topbar\s*\{[^}]*top:\s*calc\(var\(--native-titlebar-inset\) \+ var\(--mobile-header-height\)\)/su,
  )
  assert.match(mobileStyles, /\.agent-threads\[data-mobile-sheet\][^}]*native-titlebar-inset/su)
  assert.match(mobileStyles, /\.agent-threads-backdrop[^}]*native-titlebar-inset/su)
  assert.match(
    rendererStyles,
    /\.drawer-backdrop\s*\{[^}]*native-titlebar-inset/su,
  )
  assert.match(rendererStyles, /\.skip-link\s*\{[^}]*native-titlebar-inset/su)
})

test('macOS title bar overlay is an explicit window drag region', () => {
  assert.match(MAC_TITLEBAR_CSS, /html::after/)
  assert.match(MAC_TITLEBAR_CSS, /-webkit-app-region:\s*drag/)
  assert.match(MAC_TITLEBAR_CSS, /env\(titlebar-area-x,\s*0px\)/)
  assert.match(MAC_TITLEBAR_CSS, /env\(titlebar-area-width,\s*100%\)/)
})

test('macOS title bar styling is inserted into each loaded page', async () => {
  let insertedCSS

  await applyMacTitleBarStyle({
    insertCSS(css) {
      insertedCSS = css
      return Promise.resolve('stylesheet-key')
    },
  })

  assert.equal(insertedCSS, MAC_TITLEBAR_CSS)
})
