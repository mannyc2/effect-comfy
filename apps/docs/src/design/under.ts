/**
 * Pictures of what only a pointer or the keyboard brings about. They are drawn
 * by the site's own rules: each rule for `:hover`, `:active` or focus is made
 * to count for an element with `data-under` too, for as long as the page is open.
 */
import { Array, Effect, pipe, Schema, String } from "effect"
import { Component, Mount } from "effect/ui"

const counted = (state: string) => `[data-under="${state}"]`

/** An element under the pointer is in one that is under it too. */
const also = (selector: string): string =>
  pipe(
    selector,
    String.replaceAll(/:hover(?![\w-])/g, `:is(:hover, ${counted("hover")}, :has(${counted("hover")}))`),
    String.replaceAll(/:active(?![\w-])/g, `:is(:active, ${counted("active")}, :has(${counted("active")}))`),
    String.replaceAll(/:focus-visible(?![\w-])/g, `:is(:focus-visible, ${counted("focus")})`),
    String.replaceAll(/:focus-within(?![\w-])/g, `:is(:focus-within, :has(${counted("focus")}))`)
  )

const rewrite = (rules: CSSRuleList): void => {
  for (const rule of rules) {
    if (rule instanceof CSSStyleRule) {
      const next = also(rule.selectorText)
      if (next !== rule.selectorText && !String.includes(rule.selectorText, "data-under")) {
        rule.selectorText = next
      }
    }
    if ("cssRules" in rule && rule.cssRules instanceof CSSRuleList) {
      rewrite(rule.cssRules)
    }
  }
}

/** Makes the rules of the page count for its pictures. */
export const CountPictures = Mount.make("CountPictures", {}, (_: HTMLElement) =>
  Effect.sync(() => {
    Array.map(Array.fromIterable(document.styleSheets), (sheet) => rewrite(sheet.cssRules))
    return Component.noop
  })
)

/** Puts a part of a picture in a state. Without a part, it is the first element. */
export const PutUnder = Mount.make(
  "PutUnder",
  { args: { state: Schema.String, at: Schema.optional(Schema.String) } },
  (picture: HTMLElement, { at, state }) =>
    Effect.sync(() => {
      const part = at === undefined ? picture.firstElementChild : picture.querySelector(at)
      part?.setAttribute("data-under", state)
      return Component.noop
    })
)
