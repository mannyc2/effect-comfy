/** The web page that a program is the script of, or that calls it, as a browser shows it. */
import { Array, String } from "effect"
import type { Html } from "effect/ui/html"
import { Seen } from "./Output.ts"

/** What someone can do in it. */
export interface Handlers<M> {
  /** What they put into its field, and nothing while the page has words of its own there. */
  readonly words: string | undefined
  /** Whether the page is at work with the words that it has. */
  readonly isAtWork: boolean
  readonly onType: (words: string) => M
  readonly onPress: (button: string) => M
}

interface Options<M> {
  /** Where the browser has it open. */
  readonly address: string
  readonly page: ReadonlyArray<Seen>
  /** Left out where the page is only a picture of itself. */
  readonly on?: Handlers<M> | undefined
}

/** What the page says in words, one after the other. */
export const wordsIn = (page: ReadonlyArray<Seen>): ReadonlyArray<string> =>
  Array.filter(
    Array.map(
      Array.filter(page, (each) => Seen.guards.Words(each)),
      ({ text }) => text
    ),
    (text) => String.isNonEmpty(text)
  )

const PartOf = <M>(h: Html.H<M>, part: Seen, key: string, on: Handlers<M> | undefined) =>
  Seen.match(part, {
    Field: ({ value }) =>
      h.input
        .key(key)
        .class("web-page-field")
        .attrs({
          type: "text",
          "aria-label": "Words for the picture",
          readonly: on?.isAtWork === true ? "" : undefined,
          spellcheck: "false",
          autocomplete: "off"
        })
        .value(on?.words ?? value)
        .on("input", (typed) => on?.onType(typed.value)),
    Button: ({ isOff, text }) =>
      h.button
        .key(key)
        .class("web-page-button")
        .attrs({ type: "button", disabled: isOff === true ? "" : undefined })
        .on("click", () => on?.onPress(text))
        .children(text),
    Bar: ({ value = 0 }) =>
      h.div
        .key(key)
        .class("web-page-bar")
        .attrs({
          role: "progressbar",
          "aria-label": "How far the picture is",
          "aria-valuemin": "0",
          "aria-valuemax": "100",
          "aria-valuenow": `${Math.round(value * 100)}`
        })
        .style({ "--done": `${value}` }),
    Words: ({ text }) => h.p.key(key).children(text),
    Picture: ({ href, isBroken }) =>
      h.div
        .key(key)
        .class("web-page-picture", isBroken === true && "is-broken")
        .children(
          href !== undefined && h.img.key(href).attrs({ src: href, alt: "", width: "512", height: "512" }),
          isBroken === true && h.span.key("broken").children("The picture isn't there.")
        )
  })

export const WebPage = <M>(h: Html.H<M>, { address, on, page }: Options<M>) => {
  const parts = Array.map(page, (part, index) => ({ part, key: `${index}` }))
  const isPicture = ({ part }: (typeof parts)[number]) => Seen.guards.Picture(part)
  return h.div
    .class("web-page")
    .attrs({ role: "group", "aria-label": `The page at ${address}`, inert: on === undefined ? "" : undefined })
    .children(
      h.div.class("web-page-address").children(h.span.children(address)),
      h.div
        .class("web-page-body")
        .children(
          h.div.class("web-page-parts").children(
            Array.map(
              Array.filter(parts, (each) => !isPicture(each)),
              ({ key, part }) => PartOf(h, part, key, on)
            )
          ),
          Array.map(
            Array.filter(parts, (each) => isPicture(each)),
            ({ key, part }) => PartOf(h, part, key, on)
          )
        )
    )
}
