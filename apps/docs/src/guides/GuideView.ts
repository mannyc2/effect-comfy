/**
 * A guide: the words in steps, and beside them one program that grows with
 * each. On a narrow window, and without a script, what a step shows is under
 * its words instead. What comes after the last program has the whole width.
 */
import { Array, Option, Record, Schema } from "effect"
import { Component, Mount, UiSchema } from "effect/ui"
import { Html, HtmlCommand } from "effect/ui/html"
import type { Code } from "../data/Doc.ts"
import { saysAll } from "../peek/Following.ts"
import { DocsRoute } from "../routes.ts"
import { AsText } from "../ui/AsText.ts"
import { Button } from "../ui/Button.ts"
import { Heading } from "../ui/Heading.ts"
import { Goes } from "../ui/Goes.ts"
import { InlineCode, Prose } from "../ui/Prose.ts"
import { ExhibitView } from "./ExhibitView.ts"
import { Entries, type Entry, Exhibit, Guide, type Step, type Trouble } from "./Guide.ts"
import { Rail } from "./Rail.ts"
import { FollowReading } from "./Reading.ts"

const Message = UiSchema.TaggedEnum({
  Reached: { step: Schema.String },
  /** Someone points at a piece of code in the words of a step. */
  Pointed: { step: Schema.String, code: Schema.String },
  Left: {},
  /**
   * From the words of a step to what is beside them, and back. By keyboard the words of all steps are in between.
   * The step isn't always the one that is being read: its button can be in sight with another one's words.
   */
  WentBeside: { step: Schema.String },
  WentBack: {}
})
type Message = typeof Message.Type

/** The name of what is before the first step. */
const start = ""

/** What is beside the words of a step: its own, or that of the last one before it that has something. */
const besideOf = ({ opening, steps }: Guide, id: string) => {
  const parts = [{ id: start, exhibit: opening }, ...steps]
  const at = Option.getOrElse(
    Array.findFirstIndex(parts, (part) => part.id === id),
    () => 0
  )
  const exhibits = (some: typeof parts) =>
    Array.getSomes(Array.map(some, ({ exhibit }) => Option.fromUndefinedOr(exhibit)))
  return Option.orElse(Array.last(exhibits(Array.take(parts, at + 1))), () => Array.head(exhibits(parts)))
}

/** The first line of each piece of code that the words of a step name. */
const namedIn = (steps: Guide["steps"], id: string): ReadonlyArray<number> =>
  Option.match(
    Array.findFirst(steps, (step) => step.id === id),
    {
      onNone: () => [],
      onSome: ({ meant }) => Array.getSomes(Array.map(Record.values(meant), (lines) => Array.head(lines)))
    }
  )

type Blocks = Record.ReadonlyRecord<string, Code>

const TitleRef = Html.ref("GuideTitle", "h1")
const HeadingRef = Html.ref("GuideHeading", "a")
const BesideRef = Html.ref("GuideBeside", "aside")

const Title = (h: Html.H<Message>, { id, title }: Step) =>
  Heading(h, { level: 2, id, words: title, link: HeadingRef.at(id) })

const Across = (h: Html.H<Message>, words: string, onPress: Message, name?: string) =>
  h.div
    .class("across")
    .children(Button(h, { small: true, look: "outline", onPress }).attr("aria-label", name).children(words))

const StepView = (h: Html.H<Message>, step: Step, code: Blocks, isRead: boolean) =>
  h.section
    .key(step.id)
    .class("step", isRead && "is-read")
    .attrs({ id: step.id, "data-part": step.id })
    .children(
      Title(h, step),
      Prose(h, step.words, {
        code,
        id: `${step.id}-`,
        views: {
          InlineCode: (_, inline) =>
            Record.has(step.meant, inline.value)
              ? h.code
                  .class("means")
                  .on("pointerenter", Message.Pointed({ step: step.id, code: inline.value }))
                  .on("pointerleave", Message.Left())
                  .children(inline.value)
              : InlineCode(h, inline)
        }
      }),
      Across(h, "Go to the code", Message.WentBeside({ step: step.id }), `Go to the code of ${step.title}`),
      step.exhibit !== undefined &&
        h.div
          .class("step-exhibit")
          .children(ExhibitView(h, step.exhibit, { key: step.id, named: [], meant: [], folds: true }))
    )

const Troubles = (h: Html.H<Message>, troubles: ReadonlyArray<Trouble>, code: Blocks) =>
  h.dl
    .class("troubles")
    .children(
      Array.map(troubles, ({ problem, words }, index) =>
        h.div
          .key(`${index}`)
          .children(h.dt.children(Prose(h, problem)), h.dd.children(Prose(h, words, { code, id: `trouble-${index}-` })))
      )
    )

const RestView = (h: Html.H<Message>, step: Step, code: Blocks) =>
  h.section
    .key(step.id)
    .class("rest")
    .attrs({ id: step.id, "data-part": step.id })
    .children(
      Title(h, step),
      h.div
        .class("rest-words")
        .children(
          step.words.blocks.length > 0 && Prose(h, step.words, { code, id: `${step.id}-` }),
          step.troubles !== undefined && Troubles(h, step.troubles, code)
        )
    )

const Following = (h: Html.H<Message>, entries: ReadonlyArray<Entry>) =>
  h.nav
    .class("rest guide-next")
    .attrs({ "aria-labelledby": "next", ...saysAll })
    .children(
      h.h2.attr("id", "next").children("Go on with"),
      h.ul
        .class("rest-words")
        .children(
          Array.map(entries, ({ id, summary, title }) =>
            h.li
              .key(id)
              .children(
                h.a
                  .attr("href", DocsRoute.Guide.href({ params: { id } }))
                  .children(h.strong(title, Goes(h)), h.span(summary))
              )
          )
        )
    )

export const GuideView = Html.component({
  name: "GuideView",
  props: Schema.Struct({ guide: Guide, guides: Entries }),
  model: Schema.Struct({
    /** The step that is being read. */
    at: Schema.String,
    pointed: Schema.NullOr(Schema.Struct({ step: Schema.String, code: Schema.String }))
  }),
  message: Message
}).make({
  init: () => ({ at: start, pointed: null }),
  update: {
    Reached: ($, { step }) => $.evolve({ at: step }),
    Pointed: ($, pointed) => $.evolve({ pointed }),
    Left: ($) => $.evolve({ pointed: null }),
    WentBeside: ($, { step }) =>
      $.evolve({ at: step }).run(HtmlCommand.focus(BesideRef, () => Component.noop, { preventScroll: true })),
    WentBack: ($) => {
      const { at } = $.model
      const words = at === start ? TitleRef : HeadingRef.at(at)
      return $.run(HtmlCommand.focus(words, () => Component.noop, { preventScroll: true }))
    }
  },
  view: (h, { at, pointed }) => {
    const { guide, guides } = h.props
    const { code, intro, next, opening, steps, summary, title } = guide
    const meant = Option.getOrElse(
      Option.flatMap(Option.fromNullishOr(pointed), (its) =>
        Option.flatMap(
          Array.findFirst(steps, ({ id }) => id === its.step),
          ({ meant: all }) => Record.get(all, its.code)
        )
      ),
      (): ReadonlyArray<number> => []
    )
    const following = Array.getSomes(Array.map(next, (id) => Array.findFirst(guides, (each) => each.id === id)))
    /** What the guide begins with is there to be used, so it stays as someone left it while they read on. */
    const isUsed = opening !== undefined && Exhibit.guards.WebPage(opening)
    const [shown, rest] = Array.splitAt(
      steps,
      Option.match(
        Array.findLastIndex(steps, ({ exhibit }) => exhibit !== undefined),
        { onNone: () => steps.length, onSome: (last) => last + 1 }
      )
    )

    return h.div
      .class("guide")
      .onMount(FollowReading().pipe(Mount.map((step) => Message.Reached({ step }))))
      .children(
        Rail(h, { guides, guide, at }),
        h.div.class("guide-steps").children(
          h.div.class("guide-words").children(
            h.header
              .class("guide-head")
              .attr("data-part", start)
              .children(
                h.h1.ref(TitleRef).attr("tabindex", "-1").children(title),
                h.p.class("guide-summary").children(summary),
                AsText(h, { key: "as-text", props: { href: DocsRoute.Guide.href({ params: { id: guide.id } }) } }),
                Prose(h, intro, { code }),
                opening !== undefined &&
                  h.div
                    .class("step-exhibit")
                    .children(ExhibitView(h, opening, { key: "opening", named: [], meant: [], folds: false })),
                isUsed && Across(h, "Go to the page", Message.WentBeside({ step: start }))
              ),
            Array.map(shown, (step) => StepView(h, step, code, at === step.id))
          ),
          Option.match(besideOf(guide, at), {
            onNone: () => null,
            onSome: (exhibit) => {
              const isOpening = exhibit === opening
              return h.aside
                .ref(BesideRef)
                .class("guide-beside")
                .attrs({ "aria-label": "What this step is about", tabindex: "-1" })
                .children(
                  isUsed &&
                    h.div
                      .key("used")
                      .attr("hidden", isOpening ? undefined : "")
                      .children(ExhibitView(h, opening, { key: "used", named: [], meant: [], folds: false })),
                  !(isUsed && isOpening) &&
                    ExhibitView(h, exhibit, { key: "beside", named: namedIn(steps, at), meant, folds: false }),
                  (at !== start || isUsed) && Across(h, "Back to the text", Message.WentBack())
                )
            }
          })
        ),
        h.div.class("guide-rest").children(
          Array.map(rest, (step) => RestView(h, step, code)),
          following.length > 0 && Following(h, following)
        )
      )
  }
})
