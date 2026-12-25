/**
 * A card to share a picture with: the picture that a workflow made, large, and
 * beside it what made it, the prompt, the models and the settings
 * (`effect-comfy/workflow`'s `Recipe`), over the workflow as a small sketch.
 *
 * `frame` is a frame as those of `Frame` are, for `WorkflowImage` to draw, and
 * `outline` turns the view of a workflow into the sketch.
 *
 * @since 0.0.8
 */
import { Array, Number, Option, Predicate, Record, String } from "effect"
import type { Recipe } from "../workflow/Recipe.ts"
import * as Backdrop from "./Backdrop.ts"
import type { Frame, Size } from "./Frame.ts"
import type { Framing, Stage } from "./internal/frame.ts"
import { drop, ellipsized, type Pen, type Type, wrapped } from "./internal/pen.ts"
import { dark, type Theme } from "./Theme.ts"
import { type Box, isNote, type Picture, type WorkflowView } from "./WorkflowView.ts"

/**
 * What a card shows.
 *
 * - `pictures`: up to four, side by side, all of them whole. What does not fit is
 *   filled with the `backdrop`.
 * - `recipe`: what made them (`Recipe.make`). A card has no place kept for what is
 *   missing, so leave out of it what is not to be told. With nothing to tell the sketch
 *   has the place of the text, and without a sketch the pictures have all of the card.
 * - `title`: a line above the prompt.
 * - `caption`: small words at the end.
 * - `sketch`: whether to show the workflow where there is room for it, which it does
 *   unless this is `false` or its nodes would be too small to be told apart.
 * - `backdrop`: what is behind it all, the picture itself, blurred, unless given.
 *
 * @since 0.0.8
 * @category models
 */
export interface Options {
  readonly pictures: Array.NonEmptyReadonlyArray<Picture>
  readonly recipe: Recipe
  readonly title?: string | undefined
  readonly caption?: string | undefined
  readonly sketch?: boolean | undefined
  readonly backdrop?: Backdrop.Backdrop | undefined
}

// The most pictures of a card, and the most models that it names.
const most = 4
const mostModels = 2

// The start of a prompt, up to the end of a word.
const shortened = (prompt: string): string => {
  const text = String.trim(String.replaceAll(prompt, /\s+/gu, " "))
  return text.length > 200 ? `${String.replace(String.takeLeft(text, 200), /\s\S*$/u, "")}\u{2026}` : text
}

// How long the longer side of a picture is in a card that no size was asked for.
const natural = 1200

// How high a node of the sketch is on the canvas, and how high at least in the picture.
const tile = { height: 28, least: 9 }

const isLarge = ({ scale }: Stage): boolean => scale * tile.height >= tile.least

/** Where the parts of a card are. The text has two columns where it is much wider than it is high. */
interface Parts {
  readonly whole: Size
  readonly unit: number
  readonly pictures: ReadonlyArray<Box>
  readonly panel: Box
  readonly isWide: boolean
  /** Whether an app covers what is under the panel, and above the pictures. */
  readonly isCovered: boolean
  /** What is left under wide pictures beside the panel, which the sketch then has. */
  readonly strip?: Box
}

// Where a picture with this shape is in a box, as large as it can be.
const within = (box: Box, shape: number): Box => {
  const width = Math.min(box.width, box.height * shape)
  const height = width / shape
  return { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height }
}

// The ways to put this many pictures in rows and columns.
const gridsOf = (count: number): ReadonlyArray<readonly [columns: number, rows: number]> => [
  [count, 1],
  ...(count === 1 ? [] : [[1, count] as const]),
  ...(count > 2 ? [[2, 2] as const] : [])
]

const area = ({ height, width }: Size): number => width * height

const largest = <A>(all: Array.NonEmptyReadonlyArray<A>, size: (each: A) => number): A =>
  Array.reduce(all, all[0], (best, each) => (size(each) > size(best) ? each : best))

const partsOf = (
  pictures: Array.NonEmptyReadonlyArray<Picture>,
  { hasPanel, sketch }: { readonly hasPanel: boolean; readonly sketch: boolean },
  asked: Option.Option<Size>
): Parts => {
  const count = Math.min(most, pictures.length)
  const shape = pictures[0].width / pictures[0].height
  const ways = gridsOf(count)
  const share = hasPanel ? 0.62 : 1
  // As much as it can be when it then fills the side that it is on.
  const largestShare = 0.7
  const whole = Option.getOrElse(asked, () => {
    const isTall = shape <= 1.1
    const side = Math.min(natural, Math.max(pictures[0].width, pictures[0].height, natural / 2))
    const [width, height] = isTall ? [side * shape, side] : [side, side / shape]
    if (!hasPanel) {
      return { width: Math.round(width), height: Math.round(height) }
    }
    return isTall
      ? { width: Math.round(Math.max(width / share, height)), height: Math.round(height) }
      : { width: Math.round(width), height: Math.round(height / share) }
  })
  // On a phone, the app that shows a tall picture covers its top and its bottom.
  const isCovered = hasPanel && whole.height > 1.6 * whole.width
  const room: Box = isCovered
    ? { x: 0, y: 0.06 * whole.height, width: whole.width, height: 0.72 * whole.height }
    : { x: 0, y: 0, ...whole }
  // A wide card is shown narrower in a feed, so its text is larger for its area.
  const unit = Math.max(Math.sqrt(area(room)) / 870, room.width / 960)

  const above = { width: room.width, height: share * room.height, isBeside: false }
  const options = Array.flatMap(
    isCovered ? [above] : [{ width: share * room.width, height: room.height, isBeside: true }, above],
    ({ height, isBeside, width }) =>
      Array.map(ways, ([columns, rows]) => {
        const full = (room.height * shape * columns) / rows
        const wide = isBeside && full > width && full <= largestShare * room.width ? full : width
        const block = within({ x: 0, y: 0, width: wide, height }, (shape * columns) / rows)
        return { block, columns, rows, isBeside }
      })
  )
  const [first, ...rest] = options
  const chosen = first === undefined ? undefined : largest([first, ...rest], ({ block }) => area(block))
  if (chosen === undefined) {
    return { whole, unit, pictures: [], panel: room, isWide: false, isCovered }
  }
  const { block, columns, isBeside, rows } = chosen
  const hasStrip = hasPanel && sketch && isBeside && block.height < 0.75 * room.height
  // The text gets what the pictures leave on its side, and the sketch or the backdrop the rest.
  const held: Box = !hasPanel
    ? room
    : isBeside
      ? { x: room.x, y: room.y, width: block.width, height: hasStrip ? block.height : room.height }
      : { x: room.x, y: room.y, width: room.width, height: block.height }
  const panel: Box = isBeside
    ? { x: held.x + held.width, y: room.y, width: room.width - held.width, height: room.height }
    : { x: room.x, y: held.y + held.height, width: room.width, height: room.height - held.height }
  const grid = within(held, (shape * columns) / rows)
  const gap = count === 1 ? 0 : 4 * unit
  return {
    whole,
    unit,
    pictures: Array.makeBy(count, (index) => ({
      x: grid.x + ((index % columns) * grid.width) / columns + gap / 2,
      y: grid.y + (Math.floor(index / columns) * grid.height) / rows + gap / 2,
      width: grid.width / columns - gap,
      height: grid.height / rows - gap
    })),
    panel,
    isWide: panel.width > 1.7 * panel.height,
    isCovered,
    ...(hasStrip ? { strip: { ...held, y: held.y + held.height, height: room.height - held.height } } : {})
  }
}

const padding = 36

// Where the text is in the panel, and the sketch under it. Nothing is lost when an app covers the sketch.
const columnsOf = ({ isCovered, isWide, panel, strip, unit, whole }: Parts) => {
  const pad = Math.min(padding * unit, panel.width / 8, panel.height / 8)
  const inside: Box = {
    x: panel.x + pad,
    y: panel.y + pad,
    width: panel.width - 2 * pad,
    height: panel.height - 2 * pad
  }
  const left = isWide ? { ...inside, width: 0.56 * inside.width - pad / 2 } : inside
  const right = isWide ? { ...inside, x: left.x + left.width + pad, width: inside.width - left.width - pad } : inside
  const height = (isWide ? 0.3 : 0.2) * inside.height
  const under = panel.y + panel.height
  return {
    pad,
    inside,
    left,
    right,
    sketch: strip
      ? { x: strip.x + pad, y: strip.y + 0.8 * pad, width: strip.width - 2 * pad, height: strip.height - 1.6 * pad }
      : isCovered
        ? { ...inside, y: under, height: 0.7 * (whole.height - under) }
        : { ...right, y: inside.y + inside.height - height, height }
  }
}

// Numbers as people write them: a strength of 0.30000000000000004 is 0.3.
const numberText = (value: number): string => `${Number.round(value, 3)}`

// What each pass was set to, or once what is the same for all. What is not known of one is not told of any.
const throughPasses = (values: ReadonlyArray<string | undefined>): Option.Option<string> => {
  const told = Array.filter(values, (value) => Predicate.isNotUndefined(value))
  const [first, ...others] = Array.dedupe(told)
  return first === undefined || told.length < values.length
    ? Option.none()
    : others.length === 0
      ? Option.some(first)
      : Option.liftPredicate(Array.join(told, " \u{2192} "), () => told.length <= 3)
}

type Fact = readonly [label: string, value: string]

const textOf = (value: number | undefined): string | undefined => (value === undefined ? undefined : numberText(value))

const named = (label: string, value: Option.Option<string>): ReadonlyArray<Fact> =>
  Array.map(Array.fromOption(value), (text) => [label, text] as const)

const tellsAnything = ({ loras, models, passes, prompt, seed }: Recipe): boolean =>
  prompt !== undefined || seed !== undefined || models.length + loras.length + passes.length > 0

const factsOf = (recipe: Recipe, pictures: Array.NonEmptyReadonlyArray<Picture>) => {
  const { loras, models, passes, seed } = recipe
  const each = (get: (pass: Recipe["passes"][number]) => string | undefined) => throughPasses(Array.map(passes, get))
  // With a guidance of its own, a model runs with a CFG of 1, which then says nothing.
  const cfg = Option.filter(
    each((pass) => textOf(pass.cfg)),
    (text) => text !== "1" || Array.every(passes, ({ guidance }) => guidance === undefined)
  )
  const denoise = Option.filter(
    each((pass) => textOf(pass.denoise)),
    (text) => text !== "1"
  )
  const sizes = Array.dedupe(Array.map(pictures, ({ height, width }) => `${width} \u{d7} ${height}`))
  const sampler = Array.getSomes([each((pass) => pass.sampler), each((pass) => pass.scheduler)])
  const settings: ReadonlyArray<Fact> = [
    ...named(
      "Steps",
      each((pass) => textOf(pass.steps))
    ),
    ...named("CFG", cfg),
    ...named(
      "Guidance",
      each((pass) => textOf(pass.guidance))
    ),
    ...named("Sampler", sampler.length > 0 ? Option.some(Array.join(sampler, " \u{b7} ")) : Option.none()),
    ...named("Denoise", denoise),
    ...named(
      "Seed",
      Option.map(Option.fromUndefinedOr(seed), (value) => `${value}`)
    ),
    // Alone it would be a caption that says what anyone can see.
    ...(tellsAnything(recipe) && sizes.length === 1 ? [["Size", sizes[0]] as const] : [])
  ]
  return {
    models,
    loras: Array.map(
      Array.dedupe(Array.map(loras, ({ name }) => name)),
      (name) =>
        [
          name,
          Option.getOrElse(
            throughPasses(
              Array.map(
                Array.filter(loras, (lora) => lora.name === name),
                ({ strength }) => textOf(strength)
              )
            ),
            () => ""
          )
        ] as const
    ),
    settings
  }
}

// A name cut in its middle, since names of the same family of models are alike up to their end.
const cutInside = (text: string, room: number, width: (part: string) => number): string => {
  const characters = Array.fromIterable(text)
  const ends = Array.makeBy(Math.min(16, characters.length), (index) =>
    Array.join(Array.takeRight(characters, index + 1), "")
  )
  const end = Option.getOrElse(
    Array.findLast(ends, (each) => width(each) <= 0.45 * room),
    () => ""
  )
  return ellipsized(text, room, (part) => width(part), `\u{2026}${end}`)
}

/** A part of the text: how high it is, and what draws it from its top. */
interface Block {
  readonly height: number
  readonly draw: (y: number) => void
}

const nothing: Block = { height: 0, draw: () => undefined }

const line = (pen: Pen, { width, x }: Pick<Box, "x" | "width">, text: string, type: Type, height: number): Block => ({
  height,
  draw: (y) =>
    pen.text(
      { x, y: y + height / 2 + drop(type.size) },
      ellipsized(text, width, (part) => pen.width(part, type)),
      type
    )
})

const centered = (height: number, draw: (middle: number) => void): Block => ({
  height,
  draw: (y) => draw(y + height / 2)
})

const stacked = (blocks: ReadonlyArray<Block>, gap: number): Block => {
  const shown = Array.filter(blocks, ({ height }) => height > 0)
  return {
    height: Array.reduce(shown, 0, (sum, { height }) => sum + height) + gap * Math.max(0, shown.length - 1),
    draw: (y) => {
      let at = y
      for (const block of shown) {
        block.draw(at)
        at += block.height + gap
      }
    }
  }
}

// The first of these that is no higher than this, or else the last.
const fitted = (blocks: ReadonlyArray<Block>, height: number): Block =>
  Option.getOrElse(
    Option.orElse(
      Array.findFirst(blocks, (block) => block.height <= height),
      () => Array.last(blocks)
    ),
    () => nothing
  )

// The prompt as large as it can be in this room, and cut where it does not fit at the smallest.
const promptBlock = (pen: Pen, theme: Theme, { height, width, x }: Box, unit: number, prompt: string): Block => {
  const text = String.trim(String.replaceAll(prompt, /\s+/gu, " "))
  const sizes = [52, 46, 40, 34, 29, 25, 22]
  // The words that are not to be broken in two. Text without spaces between its words can be.
  const words = Array.filter(String.split(text, " "), (word) => /^[\p{Script=Latin}\p{P}\d]{1,24}$/u.test(word))
  const set = (size: number) => {
    const type = { size: size * unit, color: theme.nodes2.value, weight: 500 }
    const pitch = type.size * 1.36
    const count = Math.max(1, Math.floor(height / pitch))
    const measure = (part: string) => pen.width(part, type)
    // One more line than there is room for tells whether it fits.
    const lines = wrapped(text, width, (part) => measure(part), count + 1)
    return { type, pitch, count, measure, lines }
  }
  const tried = Array.filter(
    Array.map(sizes, (size) => set(size)),
    ({ measure }) => Array.every(words, (word) => measure(word) <= width)
  )
  const shown =
    Option.getOrUndefined(Array.findFirst(tried, ({ count, lines }) => lines.length <= Math.min(count, 7))) ??
    Option.getOrUndefined(Array.findFirst(tried, ({ count, lines }) => lines.length <= count)) ??
    set(sizes.at(-1) ?? 22)
  const { count, lines, measure, pitch, type } = shown
  const kept = Array.take(lines, count)
  const last = kept.at(-1) ?? ""
  // The start of the next line makes the last too long, so that it is cut as a text that goes on.
  const whole =
    lines.length > count
      ? [
          ...Array.dropRight(kept, 1),
          // Not in the middle of a word, unless it is the only one.
          String.replace(
            ellipsized(`${last}${Option.getOrElse(Array.get(lines, count), () => "")}`, width, (part) => measure(part)),
            /[\s,.;:]*\s\S*\u{2026}$/u,
            "\u{2026}"
          )
        ]
      : kept
  return {
    height: whole.length * pitch,
    draw: (y) =>
      pen.lines(
        { x, y: y + pitch / 2 + drop(type.size) },
        Array.map(whole, (each) => String.trimEnd(each)),
        type,
        pitch
      )
  }
}

// Each setting under its name, as many in a row as fit.
const settingsBlock = (pen: Pen, theme: Theme, { width, x }: Box, unit: number, facts: ReadonlyArray<Fact>): Block => {
  const label = { size: 15 * unit, color: theme.nodes2.icon }
  const value = { size: 20 * unit, color: theme.nodes2.value, weight: 500 }
  const [gap, pitch] = [26 * unit, 52 * unit]
  const rows: Array<Array<{ readonly fact: Fact; readonly x: number }>> = [[]]
  let at = 0
  for (const fact of facts) {
    const wide = Math.max(pen.width(fact[0], label), pen.width(fact[1], value))
    if (at > 0 && at + wide > width) {
      rows.push([])
      at = 0
    }
    rows.at(-1)?.push({ fact, x: x + at })
    at += wide + gap
  }
  // What tells least is not worth a row of its own.
  if (rows.length > 1 && Array.every(rows.at(-1) ?? [], ({ fact: [name] }) => name === "Size")) {
    rows.pop()
  }
  return {
    height: facts.length === 0 ? 0 : rows.length * pitch,
    draw: (y) => {
      for (const [index, row] of rows.entries()) {
        const top = y + index * pitch
        for (const { fact, x: left } of row) {
          pen.text({ x: left, y: top + 11 * unit + drop(label.size) }, fact[0], label)
          pen.text(
            { x: left, y: top + 32 * unit + drop(value.size) },
            ellipsized(fact[1], width, (part) => pen.width(part, value)),
            value
          )
        }
      }
    }
  }
}

// The models, each with the dot that ComfyUI has for one, and the LoRAs with a ring.
const modelsBlock = (
  pen: Pen,
  theme: Theme,
  { width, x }: Box,
  unit: number,
  { loras, models, shownLoras }: Pick<ReturnType<typeof factsOf>, "loras" | "models"> & { readonly shownLoras: number }
): Block => {
  const color = Option.getOrElse(Record.get(theme.slots, "MODEL"), () => theme.nodes2.icon)
  const dot = 11 * unit
  const beside = 22 * unit
  const name = { x: x + beside, width: width - beside }
  const modelOf = (size: number) => ({ size: size * unit, color: theme.nodes2.value, weight: 600 })
  // A long name is set smaller before it is cut.
  const model =
    Option.getOrUndefined(
      Array.findFirst([modelOf(24), modelOf(21)], (type) =>
        Array.every(Array.take(models, mostModels), (text) => pen.width(text, type) <= name.width)
      )
    ) ?? modelOf(18)
  const lora = { size: 19 * unit, color: theme.nodes2.value }
  const strength = { size: 19 * unit, color: theme.nodes2.icon }
  const more = (count: number, what: string): Block =>
    count > 0 ? line(pen, name, `+${count} ${what}`, strength, 28 * unit) : nothing
  return stacked(
    [
      ...Array.map(Array.take(models, mostModels), (text) =>
        centered(34 * unit, (middle) => {
          pen.circle({ x: x + dot / 2, y: middle }, dot / 2, { fill: color })
          const shown = cutInside(text, name.width, (part) => pen.width(part, model))
          line(pen, name, shown, model, 0).draw(middle)
        })
      ),
      more(models.length - mostModels, models.length === mostModels + 1 ? "model" : "models"),
      ...Array.map(Array.take(loras, shownLoras), ([text, amount]) =>
        centered(28 * unit, (middle) => {
          const after = amount === "" ? 0 : pen.width(amount, strength) + 12 * unit
          const shown = cutInside(text, name.width - after, (part) => pen.width(part, lora))
          pen.circle({ x: x + dot / 2, y: middle }, dot / 2 - unit, {
            fill: "none",
            stroke: color,
            strokeWidth: 2 * unit
          })
          pen.text({ x: x + beside, y: middle + drop(lora.size) }, shown, lora)
          if (amount !== "") {
            pen.text(
              { x: x + beside + pen.width(shown, lora) + 12 * unit, y: middle + drop(lora.size) },
              amount,
              strength
            )
          }
        })
      ),
      more(loras.length - shownLoras, loras.length === shownLoras + 1 ? "LoRA" : "LoRAs")
    ],
    0
  )
}

/**
 * A card with these pictures and what made them. Its `size` is that of the
 * picture asked for, or else as large as the pictures are, up to 1200 pixels. Draw it
 * of an `outline`, with `Look.overview` and a new layout.
 *
 * **Example** (Drawing a card)
 *
 * ```ts import.meta.vitest
 * import { NodeServices } from "@effect/platform-node"
 * import { Effect } from "effect"
 * import { Card, Fonts, Look, WorkflowImage, WorkflowView } from "effect-comfy/draw"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow, Recipe } from "effect-comfy/workflow"
 *
 * const editor = Effect.runSync(EditorWorkflow.decode(Samples.txt2imgEditor))
 * const view = Effect.runSync(WorkflowView.make(editor, {}))
 * const picture = { mime: "image/gif", data: "R0lGODlhAQABAAAAACwAAAAAAQABAAAC", width: 1024, height: 1024 } as const
 * const frame = Card.frame({ pictures: [picture], recipe: { ...Recipe.empty, prompt: "a cat in a hat" } })
 *
 * const svg = await Effect.runPromise(
 *   WorkflowImage.svg(Card.outline(view), { frame, look: Look.overview, embed: false }).pipe(
 *     Effect.provide(Fonts.layer),
 *     Effect.provide(NodeServices.layer)
 *   )
 * )
 * svg.includes("a cat in a hat") // => true
 * ```
 *
 * @since 0.0.8
 * @category frames
 */
export const frame = ({ backdrop, caption = "", pictures, recipe, sketch = true, title = "" }: Options): Frame => {
  const { painting } = backdrop ?? Backdrop.picture()
  const hasText = title !== "" || caption !== "" || tellsAnything(recipe)
  const layOut = (hasPanel: boolean, size: Option.Option<Size>) =>
    partsOf(pictures, { hasPanel, sketch: sketch && hasText }, size)
  // The sketch as large as it can be in a panel that it has for itself.
  const alone = (content: Size, size: Option.Option<Size>): Stage => {
    const { unit, whole, ...parts } = layOut(true, size)
    const { inside } = columnsOf({ unit, whole, ...parts })
    const canvas = within(inside, content.width / content.height)
    const scale = Math.min(canvas.width / content.width, 1.1 * unit)
    const [width, height] = [content.width * scale, content.height * scale]
    return {
      ...whole,
      canvas: {
        x: inside.x + (inside.width - width) / 2,
        y: inside.y + (inside.height - height) / 2,
        width,
        height
      },
      unit,
      scale
    }
  }
  const bare = (content: Size, size: Option.Option<Size>): Stage => {
    const { unit, whole } = layOut(false, size)
    const scale = Math.min(whole.width / content.width, whole.height / content.height, 1.1 * unit)
    return { ...whole, canvas: { x: 0, y: 0, width: content.width * scale, height: whole.height }, unit, scale }
  }
  // The canvas is as high as the picture only of a card without a panel.
  const isBare = (stage: Stage): boolean => !hasText && stage.canvas.height === stage.height
  const framing: Framing = {
    pictures: Array.take(pictures, most),
    // It is in the file, so it says no more than the card shows.
    description: Array.join(
      [
        "A picture made with ComfyUI",
        ...(recipe.models.length > 0 ? [`with ${Array.join(Array.take(recipe.models, mostModels), ", ")}`] : []),
        ...(recipe.prompt === undefined ? [] : [`from the prompt: ${shortened(recipe.prompt)}`])
      ],
      " "
    ),
    arrange: (content, size) => {
      if (!hasText) {
        const stage = alone(content, size)
        return sketch && isLarge(stage) ? stage : bare(content, size)
      }
      const parts = layOut(true, size)
      const canvas = columnsOf(parts).sketch
      const scale = Math.min(canvas.width / content.width, canvas.height / content.height, 1.1 * parts.unit)
      return {
        ...parts.whole,
        // It starts where the text above it does.
        canvas: parts.strip ? canvas : { ...canvas, width: content.width * scale },
        unit: parts.unit,
        scale
      }
    },
    draw: (pen, theme, stage, layers) => {
      const hasPanel = !isBare(stage)
      const parts = layOut(hasPanel, Option.some({ width: stage.width, height: stage.height }))
      const { panel, unit, whole } = parts
      const { icon, panel: ground, rule } = theme.nodes2
      painting(pen, { ...whole, window: panel, unit, theme, result: Option.some(pictures[0]) })
      pen.box({ x: 0, y: 0, ...whole }, 0, { fill: ground, opacity: 0.3 })
      if (hasPanel) {
        // Down to the edge, also where the text keeps clear of it, and a little under the
        // pictures, so that no line of the backdrop is left between.
        pen.box({ x: panel.x - 1, y: panel.y - 1, width: panel.width + 2, height: whole.height - panel.y + 2 }, 0, {
          fill: ground,
          opacity: 0.82
        })
        if (parts.strip) {
          pen.box({ ...parts.strip, x: -1, y: parts.strip.y - 1, height: parts.strip.height + 2 }, 0, {
            fill: ground,
            opacity: 0.7
          })
        }
      }
      for (const [picture, box] of Array.zip(pictures, parts.pictures)) {
        pen.picture(box, picture)
      }
      if (!hasText) {
        if (hasPanel) {
          layers.nodes()
        }
        return
      }
      const { left, pad, right, sketch: canvas } = columnsOf(parts)

      const facts = factsOf(recipe, pictures)
      const small = { size: 15 * unit, color: icon }
      const footer = caption === "" ? nothing : line(pen, left, caption, small, 22 * unit)
      const heading =
        title === "" ? nothing : line(pen, left, title, { size: 22 * unit, color: icon, weight: 500 }, 32 * unit)
      const gap = 24 * unit
      const bottom = left.y + left.height - footer.height - (footer.height > 0 ? gap / 2 : 0)

      // As much as there is room for, with what tells most first, and rather smaller than with less.
      // A prompt is left half of a single column.
      const space = parts.isWide
        ? right.height
        : (bottom - left.y - heading.height) * (recipe.prompt === undefined ? 1 : 0.6)
      const told = fitted(
        Array.flatMap(Array.range(0, facts.settings.length), (dropped) =>
          Array.flatMap([3, 1, 0], (loras) =>
            Array.map([unit, 0.8 * unit], (size) =>
              stacked(
                [
                  modelsBlock(pen, theme, right, size, { ...facts, shownLoras: loras }),
                  settingsBlock(pen, theme, right, size, Array.dropRight(facts.settings, dropped))
                ],
                12 * size
              )
            )
          )
        ),
        space
      )
      const factsEnd = parts.isWide ? right.y + right.height : bottom
      const room = factsEnd - left.y - told.height - (parts.isWide ? 0 : heading.height + 2 * gap)
      // The prompt comes before the sketch when there is not room for both.
      const isApart = parts.isWide || parts.isCovered || parts.strip !== undefined
      const isSketched =
        sketch &&
        (parts.strip !== undefined ||
          (isLarge(stage) &&
            (parts.isCovered || room > canvas.height + (parts.isWide || recipe.prompt === undefined ? gap : 5 * gap))))
      const sketchTop = isApart ? canvas.y : canvas.y - (left.y + left.height - bottom)
      const textEnd = isSketched && parts.strip === undefined ? sketchTop - gap : factsEnd

      const promptTop = left.y + heading.height + (heading.height > 0 ? gap / 2 : 0)
      const factsTop =
        parts.isWide || recipe.prompt === undefined ? (parts.isWide ? right.y : promptTop) : textEnd - told.height
      heading.draw(left.y)
      if (recipe.prompt !== undefined) {
        const end = parts.isWide ? bottom : factsTop - 1.6 * gap
        promptBlock(pen, theme, { ...left, height: end - promptTop }, unit, recipe.prompt).draw(promptTop)
        if (!parts.isWide) {
          pen.line(
            [
              { x: left.x, y: factsTop - 0.8 * gap },
              { x: left.x + left.width, y: factsTop - 0.8 * gap }
            ],
            { stroke: rule, strokeWidth: unit }
          )
        }
      }
      told.draw(factsTop)
      footer.draw(left.y + left.height - footer.height)
      if (parts.isWide) {
        const x = right.x - pad / 2
        pen.line([{ x, y: right.y }, { x, y: right.y + right.height }], { stroke: rule, strokeWidth: unit }) // prettier-ignore
      }
      if (isSketched) {
        pen.group({ to: { x: 0, y: sketchTop - canvas.y, scale: 1 } }, () => layers.nodes())
      }
    }
  }
  return { framing }
}

/**
 * The view of a workflow as the sketch of it on a card: each node a tile in the color
 * of what it gives, without words. It says nothing of what is in the workflow but how
 * it is built, and leaves out its notes, its groups and the names of its links, so one
 * that the editor hides is drawn as any other. On a dark card its tiles are lighter
 * than nodes are, so that they can be told from the card: give it the `theme` of the card.
 *
 * @since 0.0.8
 * @category combinators
 */
export const outline = (view: WorkflowView, theme: Theme = dark): WorkflowView => ({
  ...view,
  groups: [],
  // A hidden link would show as its name.
  links: Array.map(view.links, (link) => ({ ...link, hidden: false, name: Option.none() })),
  nodes: Array.map(
    Array.filter(view.nodes, (node) => !isNote(node)),
    (node) => ({
      ...node,
      title: "",
      widgets: [],
      badge: Option.none(),
      color: Option.none(),
      background: theme.light ? Option.none() : Option.some("#4a5162"),
      failed: false
    })
  )
})
