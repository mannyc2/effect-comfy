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

const styleRulesIn = (rules: CSSRuleList): ReadonlyArray<CSSStyleRule> =>
  Array.flatMap(Array.fromIterable(rules), (rule) => [
    ...(rule instanceof CSSStyleRule ? [rule] : []),
    ...("cssRules" in rule && rule.cssRules instanceof CSSRuleList ? styleRulesIn(rule.cssRules) : [])
  ])

/** Makes the rules of the page count for its pictures, until the page is left. */
export const countPictures = Effect.acquireRelease(
  Effect.sync(() =>
    pipe(
      Array.fromIterable(document.styleSheets),
      Array.flatMap((sheet) => styleRulesIn(sheet.cssRules)),
      Array.map((rule) => ({ rule, own: rule.selectorText })),
      Array.filter(({ own, rule }) => {
        rule.selectorText = also(own)
        return rule.selectorText !== own
      })
    )
  ),
  (changed) =>
    Effect.sync(() => {
      for (const { own, rule } of changed) {
        rule.selectorText = own
      }
    })
)

export const CountPictures = Mount.make("CountPictures", {}, (_: HTMLElement) =>
  Effect.as(countPictures, Component.noop)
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
