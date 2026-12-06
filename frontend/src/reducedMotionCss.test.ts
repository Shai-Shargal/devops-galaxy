/// <reference types="node" />
/**
 * Guards for the reduced-motion CSS. Run with `npm test`.
 *
 * CSS cannot be run by Node, so these tests read the stylesheets and check two things:
 *  - with reduced motion requested, ALL animation and transition is switched off (one global rule, so
 *    an animation added later is covered too);
 *  - everyone else is untouched: that rule sits inside the media query, and every animation the app
 *    has is still declared outside it.
 * The browser run (document.getAnimations() under an emulated preference) is the behavioural check.
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'

const SRC = new URL('./', import.meta.url)
const read = (relative: string): string => readFileSync(new URL(relative, SRC), 'utf8')
const withoutComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

/** Every stylesheet in src, by relative path. */
function allStylesheets(): Record<string, string> {
  const found: Record<string, string> = {}
  const walk = (dir: URL, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(new URL(entry.name + '/', dir), prefix + entry.name + '/')
      else if (entry.name.endsWith('.css')) found[prefix + entry.name] = withoutComments(readFileSync(new URL(entry.name, dir), 'utf8'))
    }
  }
  walk(SRC, '')
  return found
}

/** Split CSS into the bodies of its `@media (prefers-reduced-motion: reduce)` blocks and everything else. */
function splitReducedMotion(css: string): { blocks: string[]; rest: string } {
  const blocks: string[] = []
  let rest = ''
  const opener = /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{/g
  let cursor = 0
  for (let match = opener.exec(css); match; match = opener.exec(css)) {
    let depth = 1
    let i = match.index + match[0].length
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth++
      else if (css[i] === '}') depth--
      i++
    }
    blocks.push(css.slice(match.index + match[0].length, i - 1))
    rest += css.slice(cursor, match.index)
    cursor = i
    opener.lastIndex = i
  }
  return { blocks, rest: rest + css.slice(cursor) }
}

/** The declarations of the first rule in `css` whose selector list includes `selector` exactly. */
function declarationsFor(css: string, selector: string): string | null {
  for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = rule[1].split(',').map((s) => s.trim())
    if (selectors.includes(selector)) return rule[2]
  }
  return null
}

const indexCss = withoutComments(read('index.css'))
const indexParts = splitReducedMotion(indexCss)

describe('splitReducedMotion (the helper these guards rely on)', () => {
  test('separates the media block from the rest, including nested braces', () => {
    const css = 'a{x:1} @media (prefers-reduced-motion: reduce) { b{y:2} @supports (x:y) { c{z:3} } } d{w:4}'
    const { blocks, rest } = splitReducedMotion(css)
    assert.equal(blocks.length, 1)
    assert.match(blocks[0], /b\{y:2\}/)
    assert.match(blocks[0], /c\{z:3\}/)
    assert.match(rest, /a\{x:1\}/)
    assert.match(rest, /d\{w:4\}/)
    assert.doesNotMatch(rest, /b\{y:2\}/)
  })

  test('does not mistake other media queries for it', () => {
    const { blocks } = splitReducedMotion('@media (max-width: 768px) { a{x:1} } @media (prefers-reduced-motion: no-preference) { b{y:2} }')
    assert.equal(blocks.length, 0)
  })
})

describe('with reduced motion requested: everything is switched off', () => {
  const rule = indexParts.blocks.map((body) => declarationsFor(body, '*')).find((d) => d !== null) ?? null

  test('index.css has a reduced-motion block with a universal (*) rule', () => {
    assert.notEqual(rule, null)
  })

  test('that rule turns off animations, and wins over any specific rule (!important)', () => {
    assert.match(rule ?? '', /animation\s*:\s*none\s*!important/)
  })

  test('...and transitions', () => {
    assert.match(rule ?? '', /transition\s*:\s*none\s*!important/)
  })

  test('it also covers pseudo-elements, which can animate on their own', () => {
    const pseudo = indexParts.blocks.map((body) => declarationsFor(body, '*::before')).find((d) => d !== null)
    const after = indexParts.blocks.map((body) => declarationsFor(body, '*::after')).find((d) => d !== null)
    assert.match(pseudo ?? '', /animation\s*:\s*none\s*!important/)
    assert.match(after ?? '', /transition\s*:\s*none\s*!important/)
  })

  test('index.css is actually loaded by the app', () => {
    // at the start of a line, so a commented-out import does not count
    assert.match(readFileSync(new URL('main.jsx', SRC), 'utf8'), /^import\s+['"]\.\/index\.css['"]/m)
  })
})

describe('everyone else is untouched', () => {
  test('nothing outside the media query turns animation or transition off for all elements', () => {
    assert.doesNotMatch(indexParts.rest, /(^|[},\s])\*[^{}]*\{[^{}]*(animation|transition)\s*:\s*none/)
  })

  test('the app keeps all of its animations in the default stylesheet', () => {
    const used = new Set<string>()
    for (const css of Object.values(allStylesheets())) {
      const { rest } = splitReducedMotion(css)
      for (const m of rest.matchAll(/animation\s*:\s*([a-zA-Z][\w-]*)\s/g)) {
        if (m[1] !== 'none') used.add(m[1])
      }
    }
    // loading pulse, running-planet pulse, detail panel (desktop and phone), running-stage blink, modal backdrop and box
    assert.deepEqual([...used].sort(), ['blink', 'fadeIn', 'planet-pulse', 'pulse', 'slideIn', 'slideInRight', 'slideInUp'])
  })

  test('the keyframes those animations need are still defined', () => {
    const all = Object.values(allStylesheets()).join('\n')
    for (const name of ['blink', 'fadeIn', 'planet-pulse', 'pulse', 'slideIn', 'slideInRight', 'slideInUp']) {
      assert.match(all, new RegExp(`@keyframes\\s+${name}\\b`), name)
    }
  })

  test('the hover, focus and fade transitions are still there for everyone else, file by file', () => {
    // (?=[^\s;]) stops the lookahead from backtracking into the space and counting "transition: none"
    const count = (css: string): number => splitReducedMotion(css).rest.match(/transition\s*:\s*(?=[^\s;])(?!none)/g)?.length ?? 0
    const sheets = allStylesheets()
    const found = Object.fromEntries(Object.entries(sheets)
        .map(([name, css]): [string, number] => [name, count(css)])
        .filter(([, n]) => n > 0))
    assert.deepEqual(found, { 'App.css': 2, 'components/AddServiceModal.css': 3, 'components/Services.css': 6 })
  })

  test('the transition counter itself ignores "transition: none" and counts real ones', () => {
    const count = (css: string): number => css.match(/transition\s*:\s*(?=[^\s;])(?!none)/g)?.length ?? 0
    assert.equal(count('a{transition: none} b{transition:none} c{transition : none !important}'), 0)
    assert.equal(count('a{transition: all 150ms ease} b{transition:opacity 1s} c{transition : color 1s}'), 3)
  })
})
