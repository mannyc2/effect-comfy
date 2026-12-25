/** The parts that the site is made of, each at work: change its code, and it changes. */
import { Array, Record, Schema } from "effect"
import { Head, UiSchema, type View } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { LongPage } from "../reference/LongPage.ts"
import { Heading } from "../ui/Heading.ts"
import { Segments } from "../ui/Segments.ts"
import { Colors } from "./Colors.ts"
import { idOf } from "./demo.ts"
import { type Family, families, names } from "./registry.ts"
import { said } from "./said.ts"
import { Moves, Sizes } from "./Shape.ts"
import { Specimen } from "./Specimen.ts"
import { Scale, Voices } from "./Type.ts"
import { CountPictures } from "./under.ts"
import { Wires } from "./Wires.ts"

const Scheme = Schema.Literals(["system", "light", "dark"])
const Message = UiSchema.TaggedEnum({ PickedScheme: { scheme: Schema.String } })
const isScheme = Schema.is(Scheme)

const grounds = {
  colors: "Colors",
  wires: "Wires",
  typeface: "Typeface",
  size: "Size",
  motion: "Motion"
} as const

const Ground = <M>(h: Html.H<M>, id: keyof typeof grounds, words: string, ...content: ReadonlyArray<View.Content<M>>) =>
  h.section
    .key(id)
    .class("foundation")
    .attrs({ id, "data-part": id, "aria-label": grounds[id] })
    .children(
      Heading(h, { level: 3, id, words: grounds[id] }),
      h.p.class("foundation-words").children(...said(h, words)),
      ...content
    )

const Members = <M>(h: Html.H<M>, { demos, title, which }: Family) =>
  h.section
    .key(title)
    .class("design-family")
    .children(
      h.h2(title),
      h.dl
        .class("design-which")
        .children(
          Array.flatMap(which, ([when, take]) => [
            h.dt.key(when).children(when),
            h.dd.key(`${when} take`).children(...said(h, take, names))
          ])
        ),
      ...Array.map(demos, (demo) => Specimen(h, { key: idOf(demo), props: { demo: idOf(demo) } }))
    )

export const Design = Html.component({
  name: "Design",
  model: Schema.Struct({ scheme: Scheme }),
  message: Message
}).make({
  init: () => ({ scheme: "system" as const }),
  update: {
    PickedScheme: ($, { scheme }) => (isScheme(scheme) ? $.set({ scheme }).viewTransition(["scheme"]) : $.model)
  },
  head: () => [Head.title("Design"), HtmlHead.meta({ name: "robots", content: "noindex" })],
  view: (h, { scheme }) => {
    const SchemeSwitch = (name: string) =>
      Segments(h, {
        name,
        value: scheme,
        items: [
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" },
          { value: "system", label: "System" }
        ],
        onPick: (value) => Message.PickedScheme({ scheme: value })
      })
    return h.div
      .class("design")
      .attr("data-page-scheme", scheme)
      .onMount(CountPictures())
      .children(
        LongPage(h, {
          props: {
            groups: [
              {
                title: "What it stands on",
                parts: Array.map(Record.toEntries(grounds), ([id, name]) => ({ id, name }))
              },
              ...Array.map(families, ({ demos, title }) => ({
                title,
                parts: Array.map(demos, (demo) => ({ id: idOf(demo), name: demo.name }))
              }))
            ]
          },
          slots: {
            beside: SchemeSwitch("How this page is lit"),
            lead: h.header
              .class("design-head")
              .children(
                h.h1("Design"),
                h.p
                  .class("design-lead")
                  .children(
                    "Every part that this site is made of. Each is the real one, with the code that makes it: change a value there, and see what becomes of it."
                  ),
                h.div.class("design-scheme").children(SchemeSwitch("Light or dark"))
              ),
            body: h.div
              .class("design-body")
              .children(
                h.section
                  .class("design-family")
                  .children(
                    h.h2("What it stands on"),
                    Ground(
                      h,
                      "colors",
                      "Paper is for words and code. The canvas is ComfyUI’s, and only graphs and what they make are on it. What went wrong is red, what went well is green, and what someone changed is purple. The other colors are those of the wires. Each number is the contrast of the ink it is written in, and none is under 4.5.",
                      Colors(h)
                    ),
                    Ground(
                      h,
                      "wires",
                      "A type has the color of its socket in the editor. It only ever means that type: on a wire, under a name in the code, in the strip of a run.",
                      Wires(h)
                    ),
                    Ground(
                      h,
                      "typeface",
                      "All of it is Recursive, which goes from plain to casual, and from even widths to code. The site uses the four corners, one for each thing that someone reads. The canvas has Inter, as the editor does.",
                      Voices(h, { key: "voices" }),
                      Scale(h)
                    ),
                    Ground(
                      h,
                      "size",
                      "What stands in a row has one height. Under a finger, each is higher.",
                      Sizes(h)
                    ),
                    Ground(
                      h,
                      "motion",
                      "Something moves when it answers a press, or when it goes somewhere and has to be followed. For those who asked for less motion, it is just there.",
                      Moves(h, { key: "moves" })
                    )
                  ),
                ...Array.map(families, (family) => Members(h, family))
              )
          }
        })
      )
  }
})
