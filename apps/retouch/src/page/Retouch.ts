/**
 * The page for one job: this photo is right, except for one thing.
 *
 * Mark the part, say what it should be, throw out the tries that are worse until
 * one is left, and keep it. Every picture on the page shows the same spot at the
 * same size.
 *
 * @since 0.0.0
 */
import { Array, Effect, Equal, Option, Queue, Result, Schema, Stream, String } from "effect"
import { Component, Mount, Subscription, UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { RunWords } from "effect-comfy/records"
import {
  AskSlow,
  Forget,
  KeepTry,
  LayAgain,
  Mark,
  Message,
  OpenFile,
  OpenSample,
  Part,
  PointAt,
  Saved,
  SaveEach,
  SaveFile,
  ShowVersion,
  Surface
} from "./commands.ts"
import { type Facts, Progress, Runner, Slow } from "./Runner.ts"
import { Box, Divide, Look, type Scene, ShowScene, StageEvent } from "./Stage.ts"
import { Trouble } from "./trouble.ts"
import { asksForColor, begun, saysNothing, Way, wayOf, wishesIn } from "./ways.ts"

/**
 * One try at the part: what it was asked, how far it is, and whether it was
 * thrown out.
 *
 * - `number`: counts from 1 for each part.
 * - `label`: what sets it apart when each was asked for a colour of its own.
 * - `laid`: the surface it was run with. `surface` is the one it should have now.
 *
 * @since 0.0.0
 * @category models
 */
export const Try = Schema.Struct({
  id: Schema.String,
  number: Schema.Finite,
  words: Schema.String,
  label: Schema.String,
  seed: Schema.Finite,
  laid: Surface,
  surface: Surface,
  progress: Progress,
  letIn: Schema.Array(Box),
  out: Schema.Boolean
})

/**
 * @since 0.0.0
 * @category models
 */
export type Try = typeof Try.Type

/**
 * What the tries were asked for, to come back to them after a look at the photo.
 *
 * @since 0.0.0
 * @category models
 */
export const Tried = Schema.Struct({ marks: Schema.Array(Mark), way: Way, part: Part })

/**
 * The photo after a change, made to version `from`. Version 0 is the photo as it
 * was given.
 *
 * @since 0.0.0
 * @category models
 */
export const Version = Schema.Struct({ number: Schema.Finite, words: Schema.String, from: Schema.Finite })

/**
 * Where the person wants to go, though something would be lost there: to the
 * start, to a photo they dropped or chose, or to another version of this one.
 *
 * @since 0.0.0
 * @category models
 */
export const Going = UiSchema.TaggedEnum({
  Start: {},
  File: { file: Schema.instanceOf(File) },
  Sample: { path: Schema.String, name: Schema.String },
  Version: { version: Schema.Finite }
})

/**
 * @since 0.0.0
 * @category models
 */
export type Going = typeof Going.Type

/**
 * What the page knows. The pixels are the worker's.
 *
 * - `words`: the sentence as it is typed. `said` is the one that was asked last.
 * - `chosen`: whether the person chose the way, so that their words don't.
 * - `tried`: what the tries are for. The marks may have moved on since.
 * - `saying`: whether the photo is shown to mark and to say something, though there are tries.
 * - `wanted`: whether the tries begin as soon as the part's edge is found.
 * - `keeping`: the try that is on its way into the photo.
 * - `unsaved`: whether there is work that no file has: a change that was kept, or a finished try.
 * - `going`: what the person is asked about before that is lost.
 *
 * @since 0.0.0
 * @category models
 */
export const Model = Schema.Struct({
  photo: Schema.NullOr(Schema.Struct({ name: Schema.String, width: Schema.Finite, height: Schema.Finite })),
  opening: Schema.NullOr(Schema.String),
  trouble: Schema.NullOr(Trouble),
  marks: Schema.Array(Mark),
  part: Schema.NullOr(Part),
  finding: Schema.Boolean,
  wanted: Schema.Boolean,
  takesAway: Schema.Boolean,
  words: Schema.String,
  said: Schema.String,
  way: Way,
  chosen: Schema.Boolean,
  tries: Schema.Array(Try),
  tried: Schema.NullOr(Tried),
  saying: Schema.Boolean,
  asked: Schema.Finite,
  slow: Schema.Array(Slow),
  look: Schema.NullOr(Look),
  open: Schema.NullOr(Schema.String),
  onlyChanged: Schema.Boolean,
  original: Schema.Boolean,
  versions: Schema.Array(Version),
  version: Schema.Finite,
  keeping: Schema.NullOr(Schema.String),
  saved: Schema.NullOr(Saved),
  unsaved: Schema.Boolean,
  going: Schema.NullOr(Going)
})

/**
 * @since 0.0.0
 * @category models
 */
export type Model = typeof Model.Type

const HANDFUL = 4

// The most tries that are asked for at once, however many colours are listed.
const MOST = 8

const surfaceOf = (way: Way): typeof Surface.Type => (way === "color" ? "photo" : "try")

const FocusIt = Mount.make("FocusIt", {}, (field: HTMLInputElement) =>
  Effect.as(
    Effect.sync(() => {
      // On a phone the keyboard would cover the part that was just marked.
      if (!matchMedia("(pointer: coarse)").matches) {
        field.focus()
        field.setSelectionRange(field.value.length, field.value.length)
      }
    }),
    Component.noop
  )
)

/**
 * What the page is started with: how many pixels the workflow's model draws at
 * once, whether a pretend ComfyUI stands in, and photos to try.
 *
 * A sample `says` what is done to it and `shows` a picture of it with the part
 * marked. It opens like that too, with these `words` and `marks`, whose points and
 * radius are shares of the photo.
 *
 * @since 0.0.0
 * @category models
 */
export const Props = Schema.Struct({
  pixels: Schema.Finite,
  pretend: Schema.Boolean,
  samples: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      name: Schema.String,
      says: Schema.String,
      shows: Schema.String,
      words: Schema.String,
      marks: Schema.Array(Mark)
    })
  )
})

// Asks before the page closes. The browser has its own words for that.
const asksBeforeClosing = Subscription.make("unsaved", [], () =>
  Stream.callback<never>(() =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const ends = new AbortController()
        window.addEventListener("beforeunload", (event) => event.preventDefault(), { signal: ends.signal })
        return ends
      }),
      (ends) => Effect.sync(() => ends.abort())
    )
  )
)

// The browser's Back goes one step back on the page. Each step takes one of the entries that this puts into the
// browser's history, so there is always another one until the start.
const goesBack = Subscription.make("back", [], () =>
  Stream.callback<Message>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const ends = new AbortController()
        history.pushState(null, "")
        window.addEventListener(
          "popstate",
          () => {
            history.pushState(null, "")
            Queue.offerUnsafe(queue, Message.PressedBack())
          },
          { signal: ends.signal }
        )
        return ends
      }),
      (ends) =>
        Effect.sync(() => {
          ends.abort()
          history.back()
        })
    )
  )
)

const nothingMarked = {
  marks: [],
  part: null,
  finding: false,
  wanted: false,
  takesAway: false,
  look: null
} as const

const nothingSaid = { words: begun("new"), said: "", way: "new", chosen: false } as const

const nothingTried = {
  tries: [],
  tried: null,
  saying: false,
  open: null,
  onlyChanged: false,
  original: false,
  saved: null
} as const

const nothingKept = { versions: [], version: 0, keeping: null, unsaved: false, going: null } as const

// The next tries, after `before` that are there already.
const triesOf = (model: Model, before: number): ReadonlyArray<Try> => {
  const wishes = wishesIn(model.words)
  const isEach = wishes.length > 1
  const surface = surfaceOf(model.way)
  return Array.makeBy(isEach ? Math.min(wishes.length, MOST) : HANDFUL, (i) => {
    const { label, words } = wishes[i % wishes.length]!
    const number = before + i + 1
    return {
      id: `try-${model.asked + i + 1}`,
      number,
      words,
      label,
      // The same photo, part, words and number give the same picture again. Colours to choose among are
      // drawn from one number, so that nothing but the colour sets them apart.
      seed: isEach ? before + 1 : number,
      laid: surface,
      surface,
      progress: Progress.Sending(),
      letIn: [],
      out: false
    }
  })
}

const pointAt = (pixels: number, marks: Model["marks"], way: Way) =>
  PointAt.make({ marks, pixels, around: way === "around" })

// The page with the tries that the words ask for.
const trying = (model: Model): Model => {
  const { asked, look, marks, onlyChanged, part, tried, tries, way, words } = model
  if (saysNothing(words) || part === null) {
    return model
  }
  // More tries at the same part stand beside the earlier ones. Another part begins anew.
  const isSame = tried !== null && Equal.equals(tried.marks, marks) && !isTurned(tried.way, way)
  const more = triesOf(model, isSame ? tries.length : 0)
  return {
    ...model,
    ...nothingTried,
    tries: isSame ? [...tries, ...more] : more,
    tried: { marks, way, part },
    asked: asked + more.length,
    said: words,
    look: isSame && isComparing(model) ? look : null,
    onlyChanged: isSame && onlyChanged
  }
}

// What the page shows of the tries that are gone in `after` can be let go of.
const forgetting = (before: Model, after: Pick<Model, "tries">): ReadonlyArray<ReturnType<typeof Forget.make>> => {
  const ids = Array.filterMap(before.tries, ({ id }) =>
    Array.some(after.tries, (it) => it.id === id) ? Result.failVoid : Result.succeed(id)
  )
  return ids.length === 0 ? [] : [Forget.make({ ids })]
}

// At the start, with nothing of the photo left.
const begin = { photo: null, trouble: null, ...nothingMarked, ...nothingSaid, ...nothingTried, ...nothingKept } as const

// The marks of a sample, in the photo's pixels.
const marksIn = (marks: Model["marks"], { height, width }: { readonly height: number; readonly width: number }) =>
  Array.map(marks, ({ points, radius, ...mark }) => ({
    ...mark,
    points: Array.map(points, ([x, y]) => [x * width, y * height] as const),
    radius: radius * width
  }))

// The changes that are in a version, the first one first.
const lineOf = (versions: Model["versions"], version: number): Model["versions"] =>
  Option.match(
    Array.findFirst(versions, ({ number: which }) => which === version),
    { onNone: () => [], onSome: (it) => [...lineOf(versions, it.from), it] }
  )

// What was changed so far, for the file's name: "laces cream" for "Make the laces cream".
const changesOf = ({ version: shown, versions }: Model): string =>
  Array.join(
    Array.map(lineOf(versions, shown), ({ words }) =>
      String.trim(String.replace(words, /^\s*(make|turn|paint|colou?r|put|give|change)\s+(it|the|this|my)?\b/iu, ""))
    ),
    " "
  )

const isFailed = ({ progress }: Try) => Progress.guards.Failed(progress)
const isReady = ({ progress }: Try) => Progress.guards.Ready(progress)
const isGoing = (it: Try) => !it.out && !isReady(it) && !isFailed(it)

const areTaps = (marks: Model["marks"]) => Array.every(marks, ({ kind }) => kind === "tap")

// A tap can take hold of a highlight or a thread and nothing else. Nobody means that, and four tries at it are a waste.
const isSpeck = (marks: Model["marks"], part: Part | null) =>
  part !== null && !part.around && part.share < SPECK && areTaps(marks)

// The least of a photo that one points at with a finger: about 30 by 30 pixels of a thousand by a thousand.
const SPECK = 0.001

// What changes and what stays have changed places, so the edge is found anew.
const isTurned = (one: Way, other: Way) => (one === "around") !== (other === "around")

// Whether the tries are on the page, and not the photo to mark something in.
const isComparing = ({ saying, tried, tries }: Model) => tried !== null && tries.length > 0 && !saying

const factsOf = ({ progress }: Try) => (Progress.guards.Ready(progress) ? progress.facts : null)

/**
 * The tries still in the running.
 *
 * @since 0.0.0
 * @category reading
 */
export const left = ({ tries }: Model) => Array.filter(tries, ({ out }) => !out)

const changeTry = ({ tries }: Model, id: string, change: (it: Try) => Try) =>
  Array.map(tries, (it) => (it.id === id ? change(it) : it))

// Started once more, it is laid in the way it is wanted now.
const afresh = (it: Try): Try => ({ ...it, laid: it.surface, progress: Progress.Sending() })

const openAt = (model: Model, by: number) => {
  const choice = Array.filter(left(model), (it) => isReady(it))
  const at = Array.findFirstIndex(choice, ({ id }) => id === model.open)
  return Option.match(at, {
    onNone: () => model.open,
    onSome: (index) => choice[(index + by + choice.length) % choice.length]?.id ?? null
  })
}

// -----------------------------------------------------------------------------
// Pictures
// -----------------------------------------------------------------------------

const plain: Omit<Scene, "fit" | "look"> = {
  at: { x: 0, y: 0, width: 1, height: 1 },
  fills: false,
  patch: null,
  alone: false,
  sketch: null,
  quiet: false,
  around: false,
  lines: [],
  outline: false,
  marks: [],
  points: false,
  takes: true
}

const whole = ({ height, width }: { readonly width: number; readonly height: number }): Box => ({
  x: 0,
  y: 0,
  width,
  height
})

// The part with room around it: enough to see how it sits in the photo. All of the photo when that is what changes.
const near = ({ around, box }: Part, photo: { readonly width: number; readonly height: number }): Box => {
  if (around) {
    return whole(photo)
  }
  const room = Math.max(box.width, box.height) * 0.16
  const x = Math.max(0, box.x - room)
  const y = Math.max(0, box.y - room)
  return {
    x,
    y,
    width: Math.min(photo.width, box.x + box.width + room) - x,
    height: Math.min(photo.height, box.y + box.height + room) - y
  }
}

const plural = (count: number, one: string, more: string) => `${count} ${count === 1 ? one : more}`

// -----------------------------------------------------------------------------
// The component
// -----------------------------------------------------------------------------

type H = Html.H<Message>

const stage = (h: H, scene: Scene, name: string, events: (event: StageEvent) => Message | undefined) =>
  h.canvas
    .class("stage")
    .attr("aria-label", name)
    .attr("tabindex", "0")
    .onMount(ShowScene({ scene }).pipe(Mount.map((event) => events(event) ?? Component.noop)))

const PRETEND = "A pretend ComfyUI paints here, and it only knows colours."

const exampleOf = (way: Way, pretend: boolean) =>
  way === "around"
    ? pretend
      ? `${PRETEND} Say \u201cPut it on pale blue\u201d.`
      : "Name the thing and its new place: \u201cPut the shoes on white marble, in morning light\u201d."
    : pretend
      ? `${PRETEND} Say \u201cMake it dark green\u201d, or name several.`
      : "Name the thing and what it should be: \u201cMake the laces cream\u201d. List colours to get a try of each."

// What is worth knowing before this is asked. There is room for one thing, so the most pressing one is said.
const noteOf = ({ way, words }: Model, part: Part, pretend: boolean) => {
  const wishes = wishesIn(words)
  if (wishes.length > 1) {
    const labels = Array.join(
      Array.map(Array.take(wishes, MOST), ({ label }) => label),
      ", "
    )
    return wishes.length > MOST ? `A try for each of the first ${MOST}: ${labels}.` : `One try for each: ${labels}.`
  }
  if (saysNothing(words) || (pretend && way === "new" && !asksForColor(words))) {
    return exampleOf(way, pretend)
  }
  if (way !== "color" && part.softer > 1.2) {
    return way === "around"
      ? "This photo is large, so what is around it will look a little soft. What you marked stays sharp."
      : "This part is large, so it will look a little soft. A smaller part comes out sharp."
  }
  return way === "color"
    ? "Grain, seams and shadows stay as they are in your photo."
    : way === "new"
      ? "It will be drawn anew. Check it against the real thing."
      : "What you marked stays as it is, to the pixel."
}

const pressed = (is: boolean) => (is ? "true" : "false")

const button = (h: H, says: string, click: Message) => h.button.attr("type", "button").on("click", click).children(says)

const toggle = (h: H, says: string, is: boolean, click: Message) =>
  button(h, says, click).attr("aria-pressed", pressed(is))

const start = (h: H, model: Model, props: typeof Props.Type) =>
  h.main.class("start").children(
    h.div
      .class("job")
      .children(
        h.h1("Which photo is right, except for one thing?"),
        h.p("Point at it, and say what it should be. Everything else stays your photo."),
        props.pretend && h.p.class("faint").children(PRETEND)
      ),
    h.label.class("choose").children(
      model.opening === null ? "Drop it here, or choose it" : `Opening ${model.opening}`,
      h.input
        .attrs({ type: "file", accept: "image/jpeg,image/png,image/webp" })
        .class("unseen")
        .value("")
        .on("change", ({ files: [file] }) => (file === undefined ? undefined : Message.ChoseFile({ file })))
    ),
    h.div.class("samples").children(
      Array.map(props.samples, ({ name, path, says, shows }) =>
        h.button
          .key(path)
          .attr("type", "button")
          .on("click", Message.ChoseSample({ path, name }))
          .children(h.img.attrs({ src: shows, alt: "" }), h.span(says))
      )
    )
  )

const guideOf = (model: Model) =>
  model.finding
    ? "Looking for its edge"
    : model.part === null
      ? model.marks.length > 0
        ? "That took hold of nothing. Draw a line around the thing instead."
        : model.versions.length > 0
          ? "Mark the next thing that should change, or save the photo."
          : "Draw a line around it, rub over it, or tap it."
      : model.takesAway
        ? "Rub over what doesn\u2019t belong to it."
        : areTaps(model.marks)
          ? "Not quite it? Draw a line around it instead."
          : "Too little? Rub over the rest. Too much? Take it away."

const pointing = (h: H, model: Model, photo: NonNullable<Model["photo"]>, pretend: boolean) => {
  const { part } = model
  return h.main.class("point").children(
    h.div.class("photo").children(
      stage(
        h,
        {
          ...plain,
          fit: whole(photo),
          at: part?.box ?? plain.at,
          look: model.look,
          lines: part?.outline ?? [],
          outline: part !== null,
          quiet: part !== null,
          around: part?.around ?? false,
          points: true,
          takes: !model.takesAway
        },
        "The photo. Move with the arrow keys, and press Enter to mark what is under the cross.",
        (event) =>
          StageEvent.match(event, {
            Marked: (mark) =>
              Message.Marked({ mark: { kind: mark.kind, take: mark.take, points: mark.points, radius: mark.radius } }),
            Moved: ({ look }) => Message.Looked({ look }),
            Pressed: () => undefined
          })
      ),
      part !== null && saying(h, model, part, pretend),
      h.div
        .class("tools")
        .children(
          model.look !== null && button(h, "The whole photo", Message.ClickedWhole()),
          model.marks.length > 0 && button(h, "Undo", Message.ClickedUndoMark()),
          model.marks.length > 0 && toggle(h, "Take away", model.takesAway, Message.ToggledTakeAway()),
          model.marks.length > 0 && button(h, "Mark something else", Message.ClickedClearMarks())
        )
    ),
    h.footer.children(
      h.p.class("guide").children(guideOf(model)),
      model.versions.length > 0 &&
        h.nav
          .class("history")
          .attr("aria-label", "Changes so far")
          .children(
            version(h, model, 0, "As it was"),
            ...Array.map(model.versions, ({ number, words }) => version(h, model, number, words))
          ),
      h.div
        .class("ends")
        .children(
          button(h, "Another photo", Message.ClickedOther()),
          model.tries.length > 0 &&
            button(h, `Back to your ${plural(left(model).length, "try", "tries")}`, Message.ClickedTries()),
          model.versions.length > 0 && button(h, "Save as JPEG", Message.ClickedSave({ type: "image/jpeg" })),
          model.versions.length > 0 &&
            button(h, "Save the photo", Message.ClickedSave({ type: "image/png" })).class("main")
        )
    )
  )
}

const saying = (h: H, model: Model, part: Part, pretend: boolean) =>
  h.form
    .class("say")
    .on("submit", Message.Asked())
    .children(
      h.label.class("unseen").attr("for", "words").children("What should change?"),
      h.input
        // A field of its own for each mark and each kind of sentence, so that one can type on right away.
        .key(`${begun(model.way)}${model.marks.length}${areTaps(model.marks) ? "" : "+"}`)
        .attrs({ id: "words", autocomplete: "off", spellcheck: "true" })
        .value(model.words)
        .onMount(FocusIt())
        .on("input", ({ value }) => Message.UpdatedWords({ words: value })),
      h.button.class("main").attr("type", "submit").disabled(saysNothing(model.words)).children("Try it"),
      h.div
        .class("kinds")
        .attr("role", "group")
        .attr("aria-label", "What changes")
        .children(
          kind(h, model, "color", "Only its colour"),
          kind(h, model, "new", "Something new"),
          kind(h, model, "around", "Everything around it")
        ),
      h.p.class("note").children(noteOf(model, part, pretend))
    )

const kind = (h: H, model: Model, way: Way, says: string) =>
  toggle(h, says, model.way === way, Message.ChoseWay({ way }))

const version = (h: H, model: Model, number: number, says: string) =>
  toggle(h, says, model.version === number, Message.ChoseVersion({ version: number })).key(`version-${number}`)

const number = (count: number) => count.toLocaleString("en")

const seconds = (ms: number) => `${Math.max(1, Math.ceil(ms / 1000))} s left`

const said = (h: H, it: Try, part: Part) =>
  Progress.match(it.progress, {
    Sending: () => h.span.class("faint").children("Sending"),
    Waiting: ({ others }) => h.span.class("faint").children(others ? "ComfyUI has other work first" : "Waiting"),
    Loading: () => h.span.class("faint").children("Getting ready"),
    Drawing: ({ left: more, share }) =>
      h.span
        .class("faint drawing")
        .children(
          h.progress.attrs({ max: "1", value: `${share}`, "aria-label": inWords(it) }),
          share >= 1 ? "Fitting it in" : more === null ? "Drawing" : seconds(more)
        ),
    Ready: ({ facts: { around, elsewhere } }) =>
      h.span(
        part.around
          ? around.different > 0
            ? `${number(around.different)} pixels of what you marked changed`
            : "What you marked is untouched"
          : it.letIn.length > 0
            ? `${plural(it.letIn.length, "change", "changes")} elsewhere put in`
            : elsewhere.length > 0
              ? `${plural(elsewhere.length, "change", "changes")} elsewhere left out`
              : around.reach > SOFT
                ? "Only your mark and its edge changed"
                : "Only what you marked changed"
      ),
    Failed: ({ trouble }) => h.span(trouble.what)
  })

// The edge of a part is this many pixels wide.
const SOFT = 3

// How much of the photo is still the photo, counted against what the person marked.
const measuredOf = ({ letIn }: Try, { around }: Part, { different, pixels, reach }: Facts["around"]) => {
  const marked = `what you marked${letIn.length > 0 ? " and put in" : ""}`
  return around || different === 0
    ? `${number(different)} of ${number(pixels)} pixels ${around ? "of" : "outside"} ${marked} changed`
    : `${number(pixels - different)} pixels are exactly your photo. The change ends ${reach} px past ${marked}.`
}

const nameOf = ({ label, number: which }: Try) => (String.isNonEmpty(label) ? String.capitalize(label) : `${which}`)

const inWords = (it: Try) => (String.isNonEmpty(it.label) ? nameOf(it) : `Try ${it.number}`)

// Said once, for the first try that was slow for a reason worth knowing.
const slowOf = (model: Model): string | null =>
  Option.getOrNull(
    Array.findFirst(
      Array.filter(left(model), (it) => isReady(it)),
      (it) =>
        Option.map(
          Array.findFirst(model.slow, ({ id }) => id === it.id),
          ({ says }) => `${inWords(it)} ${says}`
        )
    )
  )

// The same thing usually stops every try, so it is said once.
const troublesOf = (tries: ReadonlyArray<Try>): ReadonlyArray<Trouble> =>
  Array.dedupeWith(
    Array.filterMap(tries, ({ progress }) =>
      Progress.guards.Failed(progress) ? Result.succeed(progress.trouble) : Result.failVoid
    ),
    (one, other) => one.what === other.what
  )

const looks = (event: StageEvent) => (StageEvent.guards.Moved(event) ? Message.Looked({ look: event.look }) : undefined)

const inPhoto = ({ region }: Part, { height, width, x, y }: Box): Box => ({
  x: region.x + x,
  y: region.y + y,
  width,
  height
})

// Where the model also changed something.
const otherPlaces = (it: Try, part: Part): ReadonlyArray<Box> =>
  Array.map(factsOf(it)?.elsewhere ?? [], (spot) => inPhoto(part, spot))

// Where the join between the photo and the try shows, when that is one place to look at and not all of the edge.
const seamOf = (it: Try, part: Part): ReadonlyArray<Box> => {
  const seam = factsOf(it)?.seam ?? null
  const isOnePlace = seam !== null && seam.width * seam.height < part.box.width * part.box.height * 0.2
  return isOnePlace ? [inPhoto(part, seam)] : []
}

const comparing = (h: H, model: Model, photo: NonNullable<Model["photo"]>, part: Part) => {
  const choice = left(model)
  const fit = near(part, photo)
  const areAllBroken = choice.length > 0 && Array.every(choice, (it) => isFailed(it))
  // Sentences differ once something else was said in between.
  const areMixed = Array.dedupe(Array.map(model.tries, ({ label, words }) => (label === "" ? words : ""))).length > 1
  const scene = (it: Try | null): Scene => ({
    ...plain,
    fit,
    at: part.box,
    fills: true,
    look: model.look,
    lines: part.outline,
    around: part.around,
    quiet: it !== null && !isReady(it) && !model.original,
    patch:
      it !== null && isReady(it) && !model.original
        ? { name: `${model.onlyChanged ? "changed" : "patch"}:${it.id}`, box: part.region }
        : null,
    alone: it !== null && isReady(it) && model.onlyChanged && !model.original,
    sketch: it !== null && isGoing(it) && !model.original ? { name: `sketch:${it.id}`, box: part.region } : null,
    marks: it !== null && model.onlyChanged && !model.original ? otherPlaces(it, part) : []
  })
  return h.main
    .class("compare", model.original && "holding")
    .onMount(Divide({ cells: areAllBroken ? 2 : choice.length + 1, aspect: fit.width / fit.height }))
    .children(
      h.figure.key("original").children(
        stage(h, scene(null), "Your photo", (event) => looks(event)),
        h.figcaption(h.b("Your photo"))
      ),
      ...(areAllBroken
        ? [broken(h, choice)]
        : Array.map(choice, (it) =>
            h.figure.key(it.id).children(
              stage(h, scene(it), inWords(it), (event) =>
                StageEvent.guards.Pressed(event)
                  ? isReady(it)
                    ? Message.OpenedTry({ id: it.id })
                    : undefined
                  : looks(event)
              ),
              h.figcaption(
                h.b(nameOf(it)),
                h.p.class("how").children(areMixed && h.span.class("asks").children(it.words), said(h, it, part)),
                isFailed(it) && button(h, "Again", Message.ClickedAgain({ ids: [it.id] })),
                button(h, isGoing(it) ? "Stop" : "Throw out", Message.ThrewOut({ id: it.id })).attr(
                  "aria-label",
                  `${isGoing(it) ? "Stop" : "Throw out"} ${inWords(it)}`
                ),
                isReady(it) &&
                  button(h, model.keeping === it.id ? "Keeping it" : "Keep", Message.ClickedKeep({ id: it.id }))
                    .class("keep")
                    .disabled(model.keeping !== null)
                    .attr("aria-label", `Keep ${inWords(it)}`)
              )
            )
          )),
      asking(h, model, part)
    )
}

const broken = (h: H, choice: ReadonlyArray<Try>) =>
  h.section
    .key("broken")
    .class("broken")
    .attr("role", "alert")
    .children(
      ...Array.map(troublesOf(choice), ({ help, what }) =>
        h.div.key(what).children(h.h2(`${what}.`), h.p.class("faint").children(help))
      ),
      h.div
        .class("acts")
        .children(
          button(h, "Try again", Message.ClickedAgain({ ids: Array.map(choice, ({ id }) => id) })).class("main"),
          button(h, "Mark another part", Message.ClickedBack())
        )
    )

const hintOf = (model: Model) =>
  slowOf(model) ??
  (Array.some(left(model), (it) => isReady(it))
    ? model.tried?.part.around === true
      ? "Press a picture and look along the edge. A bit of the old background can stick to it."
      : "Hold a picture to see your photo there. Press it to see it large."
    : Array.some(model.tries, ({ label }) => String.isNonEmpty(label))
      ? "One picture for each colour."
      : "Four tries, so that you can choose.")

// The words that were said, in the place the pictures leave free. They can be changed right there.
const asking = (h: H, model: Model, part: Part) => {
  const choice = left(model)
  const isEach = wishesIn(model.words).length > 1
  const isNew = model.words !== model.said
  const thrown = Array.findLast(model.tries, ({ out }) => out)
  const allFailed = Array.every(choice, (it) => isFailed(it))
  const troubles = allFailed ? [] : troublesOf(choice)
  return h.form
    .key("asked")
    .class("asked")
    .on("submit", Message.Asked())
    .children(
      h.div.class("said").children(
        h.label.class("unseen").attr("for", "words").children("What should change?"),
        h.textarea
          .attrs({ id: "words", rows: "1", spellcheck: "true" })
          .value(model.words)
          .on("input", ({ value }) => Message.UpdatedWords({ words: value }))
          .on("keydown", ({ key }) => (key === "Enter" ? Message.Asked() : undefined), { preventDefault: true }),
        ...(troubles.length > 0
          ? Array.map(troubles, ({ help, what }) => h.p.key(what).children(h.b(`${what}.`), " ", help))
          : [
              h.p
                .key("hint")
                .class("faint")
                .children(allFailed ? "Or say it differently here." : hintOf(model))
            ])
      ),
      h.div.class("acts").children(
        (isNew || !allFailed) &&
          h.button
            .attr("type", "submit")
            .class(isNew && "main")
            .disabled(saysNothing(model.words))
            .children(isNew ? "Try it" : isEach ? "One more of each" : "Four more"),
        !allFailed &&
          !part.around &&
          toggle(
            h,
            "Only its colour",
            Array.every(choice, ({ surface }) => surface === "photo"),
            Message.ChoseWay({ way: Array.every(choice, ({ surface }) => surface === "photo") ? "new" : "color" })
          ),
        !allFailed && toggle(h, "Show only the change", model.onlyChanged, Message.ToggledOnlyChanged()),
        model.look !== null && button(h, "Zoom out", Message.ClickedWhole()),
        Array.some(model.tries, ({ label }) => String.isNonEmpty(label)) &&
          Array.some(choice, (it) => isReady(it)) &&
          button(h, "Save each one", Message.ClickedSaveEach()),
        Option.isSome(thrown) && button(h, "Bring back the last one", Message.TookBack()),
        button(h, "Back to the photo", Message.ClickedBack())
      )
    )
}

const looking = (h: H, model: Model, photo: NonNullable<Model["photo"]>, part: Part, it: Try) => {
  const facts = factsOf(it)
  const spots = facts?.elsewhere.length ?? 0
  const put = it.letIn.length
  return h.main.class("large", model.original && "holding").children(
    h.div.class("photo").children(
      stage(
        h,
        {
          ...plain,
          fit: whole(photo),
          look: model.look,
          lines: part.outline,
          around: part.around,
          patch:
            !model.original && facts !== null
              ? { name: `${model.onlyChanged ? "changed" : "patch"}:${it.id}`, box: part.region }
              : null,
          alone: facts !== null && model.onlyChanged && !model.original,
          // One kind of ring at a time: the one that the words below are about.
          marks: model.original || put > 0 ? [] : spots > 0 ? otherPlaces(it, part) : seamOf(it, part)
        },
        `${inWords(it)} in the photo`,
        (event) => looks(event)
      )
    ),
    h.footer.children(
      h.div(
        button(h, "Back to all", Message.ClosedTry()),
        model.look !== null && button(h, "Zoom out", Message.ClickedWhole())
      ),
      facts !== null &&
        h.p
          .class("measured")
          .children(
            h.span(h.b(inWords(it)), " ", measuredOf(it, part, facts.around)),
            h.span
              .class("faint")
              .children(
                put > 0
                  ? `What it changed elsewhere, in ${plural(put, "place", "places")}, is in your photo now.`
                  : spots > 0
                    ? `It also changed ${plural(spots, "place", "places")} elsewhere, which ${spots === 1 ? "was" : "were"} left out. Put ${spots === 1 ? "it" : "them"} in if that is a shadow or a reflection.`
                    : seamOf(it, part).length > 0
                      ? "The join may show at the ring."
                      : Progress.guards.Ready(it.progress)
                        ? `Took ${RunWords.duration(it.progress.ms)}. Hold the picture, or space, to see your photo.`
                        : ""
              )
          ),
      h.div.class("ends").children(
        (put > 0 || spots > 0) &&
          toggle(
            h,
            put > 0 ? "Put in" : spots === 1 ? "Put it in" : "Put them in",
            put > 0,
            Message.ToggledLetIn({ id: it.id })
          ),
        toggle(h, "Show only the change", model.onlyChanged, Message.ToggledOnlyChanged()),
        button(h, "Throw out", Message.ThrewOut({ id: it.id })),
        button(h, model.keeping === null ? "Keep this one" : "Keeping it", Message.ClickedKeep({ id: it.id }))
          .class("main")
          .disabled(model.keeping !== null)
      )
    )
  )
}

// Whether the file arrived is the browser's to know: it may ask where to put it, or be told not to.
const savedSays = ({ different, files, own, pixels, type }: typeof Saved.Type) => {
  const [handed, each] =
    files > 1
      ? [`Your browser is saving ${files} files.`, "each of them is"]
      : ["Your browser is saving the file.", "it is"]
  if (different > 0) {
    return type === "image/jpeg"
      ? `${handed} It looks as it does here, but a JPEG rounds colours a little everywhere, in your photo too. If nothing at all may change, use \u201cSave the photo\u201d.`
      : `${handed} But opened again, ${number(different)} of its ${number(pixels)} pixels differ from what you see here.`
  }
  return `${handed} Opened again, ${each} exactly what you saw here: ${number(own)} of the ${number(pixels)} pixels are your photo\u2019s own, and the rest is what you changed.`
}

const FocusHere = Mount.make("FocusHere", {}, (element: HTMLElement) =>
  Effect.as(
    Effect.sync(() => element.focus()),
    Component.noop
  )
)

// What would be lost, and the ways on from here.
const question = (h: H, model: Model, going: Going) => {
  const hasChanges = model.versions.length > 0
  const [says, leave] = Going.guards.Version(going)
    ? ["Your tries are for the photo as it is now.", "Drop the tries"]
    : [
        hasChanges ? "Your changes aren\u2019t saved." : "You haven\u2019t kept any of your tries.",
        Going.match(going, {
          Start: () => (hasChanges ? "Leave them" : "Leave"),
          File: ({ file }) => `Open ${file.name}`,
          Sample: ({ name }) => `Open ${name}`,
          Version: () => ""
        })
      ]
  return h.div
    .key("question")
    .class("slab asks")
    .attrs({ role: "alertdialog", "aria-label": says })
    .children(
      h.p(says),
      button(h, "Stay here", Message.ClickedStay()).class("main").onMount(FocusHere()),
      // What is saved is what is shown, so an older version would leave the changes behind.
      hasChanges &&
        model.version === model.versions.length &&
        !Going.guards.Version(going) &&
        button(h, "Save the photo", Message.ClickedSave({ type: "image/png" })),
      button(h, leave, Message.ClickedLeave())
    )
}

/**
 * The page. It needs the worker (`Studio`) and a `Runner`.
 *
 * @since 0.0.0
 * @category components
 */
export const Retouch = Html.component({ name: "Retouch", props: Props, model: Model, message: Message }).make({
  init: (): Model => ({
    photo: null,
    opening: null,
    trouble: null,
    ...nothingMarked,
    ...nothingSaid,
    ...nothingTried,
    ...nothingKept,
    asked: 0,
    slow: []
  }),
  update: {
    ChoseFile: ($, { file }) =>
      $.model.unsaved
        ? $.evolve({ going: Going.File({ file }) })
        : $.evolve({ opening: file.name, trouble: null }).run(OpenFile.make({ file })),
    ChoseSample: ($, { name, path }) =>
      $.model.unsaved
        ? $.evolve({ going: Going.Sample({ name, path }) })
        : $.evolve({ opening: name, trouble: null }).run(OpenSample.make({ path, name })),
    OpenedPhoto: ($, { height, name, reduced, sample, width }) => {
      const begins = Option.getOrNull(Array.findFirst($.props.samples, ({ path }) => path === sample))
      const marks = begins === null ? [] : marksIn(begins.marks, { width, height })
      const way = begins === null ? "new" : wayOf(begins.words)
      return $.evolve({
        photo: { name, width, height },
        opening: null,
        trouble: reduced
          ? {
              what: "This photo has more colours than a web page keeps",
              help: "The saved file has sRGB\u2019s, so its strongest ones will be a little duller."
            }
          : null,
        ...nothingMarked,
        ...nothingSaid,
        ...nothingTried,
        ...nothingKept,
        ...(begins === null ? {} : { marks, way, words: begins.words, finding: true })
      }).run(pointAt($.props.pixels, marks, way), ...forgetting($.model, nothingTried))
    },
    FailedOpen: ($, { trouble }) => $.evolve({ opening: null, trouble }),
    ClickedOther: ($) =>
      $.model.unsaved ? $.evolve({ going: Going.Start() }) : $.evolve(begin).run(...forgetting($.model, nothingTried)),
    // The same step as the button that leads back from what is on the page.
    PressedBack: ($) => {
      const { going, open, unsaved } = $.model
      return going !== null
        ? $.evolve({ going: null })
        : open !== null
          ? $.evolve({ open: null, look: null, original: false })
          : isComparing($.model)
            ? $.evolve({ saying: true, look: null, saved: null })
            : unsaved
              ? $.evolve({ going: Going.Start() })
              : $.evolve(begin).run(...forgetting($.model, nothingTried))
    },
    ClickedStay: ($) => $.evolve({ going: null }),
    ClickedLeave: ($) => {
      const { going } = $.model
      return going === null
        ? $.model
        : Going.match(going, {
            Start: () => $.evolve(begin).run(...forgetting($.model, nothingTried)),
            File: ({ file }) =>
              $.evolve({ going: null, opening: file.name, trouble: null }).run(OpenFile.make({ file })),
            Sample: ({ name, path }) =>
              $.evolve({ going: null, opening: name, trouble: null }).run(OpenSample.make({ path, name })),
            Version: ({ version: wanted }) => $.evolve({ going: null }).run(ShowVersion.make({ version: wanted }))
          })
    },
    Marked: ($, { mark }) => {
      // A line says more than a tap does, so it takes the place of taps that took hold of the wrong thing.
      const isInstead = mark.kind === "loop" && mark.take && areTaps($.model.marks)
      const marks = isInstead ? [mark] : [...$.model.marks, mark]
      return $.evolve({ marks, finding: true, wanted: false, trouble: null, saved: null }).run(
        pointAt($.props.pixels, marks, $.model.way)
      )
    },
    PointedAt: ($, { part: under }) => {
      const part = isSpeck($.model.marks, under) ? null : under
      const found: Model = { ...$.model, part, finding: false, wanted: false }
      const next = $.model.wanted ? trying(found) : found
      return $.evolve(next).run(...forgetting($.model, next))
    },
    ClickedUndoMark: ($) => {
      const marks = $.model.marks.slice(0, -1)
      return $.evolve({ marks, finding: true, wanted: false }).run(pointAt($.props.pixels, marks, $.model.way))
    },
    ClickedClearMarks: ($) => $.evolve({ ...nothingMarked }).run(pointAt($.props.pixels, [], $.model.way)),
    ToggledTakeAway: ($) => $.evolve({ takesAway: (takes) => !takes }),
    UpdatedWords: ($, { words }) => {
      const { chosen, marks, way } = $.model
      const meant = chosen || saysNothing(words) ? way : wayOf(words)
      const isTurning = isTurned(way, meant)
      // Next to its tries a sentence is about the same part. What is around it is another one.
      if (isTurning && isComparing($.model)) {
        return $.evolve({ words })
      }
      return isTurning
        ? $.evolve({ words, way: meant, finding: true }).run(pointAt($.props.pixels, marks, meant))
        : $.evolve({ words, way: meant })
    },
    // A try is asked for once. What was drawn can go into the photo either way.
    ChoseWay: ($, { way }) => {
      const surface = surfaceOf(way)
      if (!isComparing($.model)) {
        const words = saysNothing($.model.words) ? begun(way) : $.model.words
        return isTurned($.model.way, way)
          ? $.evolve({ way, chosen: true, words, finding: true }).run(pointAt($.props.pixels, $.model.marks, way))
          : $.evolve({ way, chosen: true, words })
      }
      return $.evolve({ way, chosen: true, tries: Array.map($.model.tries, (it) => ({ ...it, surface })) }).run(
        ...Array.map(
          Array.filter($.model.tries, (it) => isReady(it) && it.surface !== surface),
          ({ id, letIn }) => LayAgain.make({ id, surface, letIn })
        )
      )
    },
    // While the part's edge is looked for it is another part's still, so the tries wait for it.
    Asked: ($) => {
      const next = $.model.finding ? { ...$.model, wanted: true } : trying($.model)
      return $.evolve(next).run(...forgetting($.model, next))
    },
    ProgressedTry: ($, { id, progress }) => {
      const isDone = Progress.guards.Ready(progress)
      const next = $.evolve({
        tries: changeTry($.model, id, (it) => ({ ...it, progress })),
        unsaved: $.model.unsaved || isDone
      })
      if (!isDone) {
        return next
      }
      const waiting = Array.findFirst($.model.tries, (it) => it.id === id && it.laid !== it.surface)
      return Option.match(waiting, {
        onNone: () => next.run(AskSlow.make()),
        onSome: ({ letIn, surface }) => next.run(AskSlow.make(), LayAgain.make({ id, surface, letIn }))
      })
    },
    ToldSlow: ($, { slow }) => $.evolve({ slow }),
    RelaidTry: ($, { facts, id }) =>
      $.evolve({
        tries: changeTry($.model, id, (it) =>
          Progress.guards.Ready(it.progress) ? { ...it, progress: Progress.Ready({ ...it.progress, facts }) } : it
        )
      }),
    Looked: ($, { look }) => $.evolve({ look }),
    OpenedTry: ($, { id }) => $.evolve({ open: id, look: null }),
    PressedNumber: ($, { number: pressedNumber }) =>
      Option.match(
        Array.findFirst(left($.model), (it) => it.number === pressedNumber && isReady(it)),
        { onNone: () => $.model, onSome: ({ id }) => $.evolve({ open: id }) }
      ),
    SteppedTry: ($, { by }) => $.evolve({ open: openAt($.model, by) }),
    ClosedTry: ($) => $.evolve({ open: null, look: null, original: false }),
    ThrewOut: ($, { id }) => {
      const next = $.model.open === id ? openAt($.model, 1) : $.model.open
      return $.evolve({
        tries: changeTry($.model, id, (it) => ({ ...it, out: true })),
        open: next === id ? null : next
      })
    },
    TookBack: ($) =>
      Option.match(
        Array.findLast($.model.tries, ({ out }) => out),
        {
          onNone: () => $.model,
          onSome: ({ id }) =>
            $.evolve({
              tries: changeTry($.model, id, (it) => ({ ...(isReady(it) ? it : afresh(it)), out: false }))
            })
        }
      ),
    ToggledLetIn: ($, { id }) =>
      Option.match(
        Array.findFirst($.model.tries, (it) => it.id === id),
        {
          onNone: () => $.model,
          onSome: (asked) => {
            const { surface } = asked
            const places = Array.map(factsOf(asked)?.elsewhere ?? [], ({ height, width, x, y }) => ({
              x,
              y,
              width,
              height
            }))
            const letIn = asked.letIn.length > 0 ? [] : places
            return $.evolve({ tries: changeTry($.model, id, (it) => ({ ...it, letIn })) }).run(
              LayAgain.make({ id, surface, letIn })
            )
          }
        }
      ),
    ClickedAgain: ($, { ids }) =>
      $.evolve({ tries: Array.map($.model.tries, (it) => (Array.contains(ids, it.id) ? afresh(it) : it)) }),
    ClickedWhole: ($) => $.evolve({ look: null }),
    ToggledOnlyChanged: ($) => $.evolve({ onlyChanged: (only) => !only }),
    HeldOriginal: ($, { held }) => $.evolve({ original: held }),
    ClickedBack: ($) => $.evolve({ saying: true, open: null, look: null, saved: null }),
    ClickedTries: ($) => {
      const { marks, tried, way } = $.model
      if (tried === null) {
        return $.model
      }
      const next = $.evolve({
        ...nothingMarked,
        marks: tried.marks,
        part: tried.part,
        way: isTurned(way, tried.way) ? tried.way : way,
        saying: false
      })
      return Equal.equals(marks, tried.marks) && !isTurned(way, tried.way)
        ? next
        : next.run(pointAt($.props.pixels, tried.marks, tried.way))
    },
    ClickedKeep: ($, { id }) =>
      Option.match(
        Array.findFirst($.model.tries, (it) => it.id === id && isReady(it) && $.model.keeping === null),
        {
          onNone: () => $.model,
          onSome: ({ words }) =>
            $.evolve({ keeping: id }).run(KeepTry.make({ id, words, version: $.model.versions.length + 1 }))
        }
      ),
    KeptTry: ($, { version: kept, words }) =>
      $.evolve({
        versions: [...$.model.versions, { number: kept, words, from: $.model.version }],
        version: kept,
        keeping: null,
        unsaved: true,
        ...nothingMarked,
        ...nothingSaid,
        ...nothingTried
      }).run(pointAt($.props.pixels, [], "new"), ...forgetting($.model, nothingTried)),
    // Tries belong to the photo they were made for.
    ChoseVersion: ($, { version: wanted }) =>
      wanted === $.model.version
        ? $.model
        : $.model.tries.length > 0
          ? $.evolve({ going: Going.Version({ version: wanted }) })
          : $.run(ShowVersion.make({ version: wanted })),
    ShowedVersion: ($, { version: shown }) =>
      $.evolve({ version: shown, ...nothingMarked, ...nothingTried }).run(
        pointAt($.props.pixels, [], $.model.way),
        ...forgetting($.model, nothingTried)
      ),
    ClickedSave: ($, { type }) =>
      $.evolve({ going: null }).run(
        SaveFile.make({
          name: $.model.photo?.name ?? "photo",
          label: changesOf($.model),
          type,
          version: $.model.version
        })
      ),
    ClickedSaveEach: ($) =>
      $.run(
        SaveEach.make({
          name: $.model.photo?.name ?? "photo",
          tries: Array.map(
            Array.filter(left($.model), (it) => isReady(it)),
            (it) => ({ id: it.id, label: String.isNonEmpty(it.label) ? it.label : `${it.number}` })
          ),
          version: $.model.version
        })
      ),
    // An older version was saved, or another try was kept since: the newest change is in no file yet.
    SavedFile: ($, saved) => $.evolve({ saved, unsaved: $.model.unsaved && saved.version !== $.model.versions.length }),
    FailedWork: ($, { trouble }) => $.evolve({ trouble, finding: false, wanted: false, keeping: null })
  },
  view: (h, model) => {
    const opened = Array.findFirst(model.tries, ({ id }) => id === model.open)
    const { photo, tried } = model
    return h.div
      .class("app")
      .dropTarget({ accepts: ["Files"], dropEffect: "copy" })
      .on("drop", ({ files: [file] }) => (file === undefined ? undefined : Message.ChoseFile({ file })))
      .children(
        photo === null
          ? start(h, model, h.props)
          : tried === null || !isComparing(model)
            ? pointing(h, model, photo, h.props.pretend)
            : Option.match(opened, {
                onNone: () => comparing(h, model, photo, tried.part),
                onSome: (it) => looking(h, model, photo, tried.part, it)
              }),
        h.p
          .class("unseen")
          .attr("role", "status")
          .children(
            isComparing(model) &&
              `${Array.filter(left(model), (it) => isReady(it)).length} of ${plural(left(model).length, "try is", "tries are")} ready`
          ),
        model.going !== null && question(h, model, model.going),
        model.trouble !== null &&
          h.p.class("slab").attr("role", "alert").children(model.trouble.what, ". ", model.trouble.help),
        model.saved !== null &&
          model.going === null &&
          h.p.class("slab").attr("role", "status").children(savedSays(model.saved))
      )
  },
  subscriptions: ({ model }) => [
    ...Array.map(
      // While one is kept the others stop, since they would be gone in a moment and the worker has better things to do.
      Array.filter(model.tries, (it) => isGoing(it) && model.keeping === null),
      ({ id, laid, seed, words }) =>
        Subscription.make("try", [id, words, seed], () =>
          Stream.unwrap(Runner.useSync((runner) => runner.run({ id, words, seed, surface: laid }))).pipe(
            Stream.map((progress) => Message.ProgressedTry({ id, progress }))
          )
        )
    ),
    model.photo !== null && goesBack,
    model.unsaved && asksBeforeClosing,
    model.going !== null && HtmlSubscription.keySequences([{ key: "Escape", message: Message.ClickedStay() }]),
    model.going === null &&
      isComparing(model) &&
      HtmlSubscription.keySequences([
        ...Array.map(
          Array.filter(left(model), ({ number: which }) => which < 10),
          ({ number: which }) => ({ key: `${which}`, message: Message.PressedNumber({ number: which }) })
        ),
        { key: " ", message: Message.HeldOriginal({ held: true }) },
        { key: "0", message: Message.ClickedWhole() },
        ...(model.open === null
          ? []
          : [
              { key: "ArrowRight", message: Message.SteppedTry({ by: 1 }) },
              { key: "ArrowLeft", message: Message.SteppedTry({ by: -1 }) },
              { key: "Escape", message: Message.ClosedTry() },
              { key: "x", message: Message.ThrewOut({ id: model.open }) },
              { key: "k", message: Message.ClickedKeep({ id: model.open }) }
            ])
      ]),
    model.original &&
      HtmlSubscription.onDocument(
        "keyup",
        ({ key: up }) => (up === " " ? Message.HeldOriginal({ held: false }) : undefined),
        {
          preventDefault: true
        }
      )
  ]
})
