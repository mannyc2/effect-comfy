/** The run at a moment, drawn: the program's pictures, and under them each server with its prompts in time. */
import { Array, Number, Option } from "effect"
import { Scene } from "effect-diagram"
import { steps } from "../../../samples/draw.ts"
import { type Box, type Form, forms, type Shape } from "./forms.ts"
import { orders } from "./order.ts"
import { isDone, type Lane, lastOf, type Span, spansOf, type Story } from "./story.ts"

type Mark = Scene.Mark

const always = (color: string): Scene.Swatch => ({ light: color, dark: color })
const palette = {
  band: always("#26262a"),
  tile: always("#37373c"),
  line: always("#5f606a"),
  hatch: always("#4c4d55"),
  faint: always("#393a40"),
  text: always("#e2e2e4"),
  soft: always("#a9abb4"),
  danger: always("#ff9d94")
}
// The page has both forms, one of them hidden, and a pattern that is hidden can't be used by the other.
const fillsOf = (form: Form): NonNullable<Scene.Defs["fills"]> => ({
  [`loading-${form}`]: {
    _tag: "Pattern",
    kind: "hatch",
    size: 7,
    color: "hatch",
    background: "#2a2a2e",
    strokeWidth: 1.25
  },
  [`gone-${form}`]: { _tag: "Pattern", kind: "hatch", size: 9, color: "danger", strokeWidth: 1, opacity: 0.5 }
})

/** The way of a prompt to a server, and of its picture back. */
const flight = 420
/** The drawing has room for a run without trouble. One that takes longer is drawn smaller. */
const usual = 12_000

const ease = (share: number): number => {
  const at = Number.clamp(share, { minimum: 0, maximum: 1 })
  return 1 - (1 - at) ** 3
}
const between = (from: number, to: number, share: number): number => from + (to - from) * share
const onTheWay = (from: Box, to: Box, share: number): Box => ({
  x: between(from.x, to.x, share),
  y: between(from.y, to.y, share),
  width: between(from.width, to.width, share),
  height: between(from.height, to.height, share)
})

const pictureOf = (prompt: number): string =>
  `/pictures/small/${Option.match(Array.get(orders, prompt), { onNone: () => "noise", onSome: ({ word }) => word })}.webp`

const Rect = (id: string, box: Box, paint: Scene.Paint, radius = 5): Mark => ({
  _tag: "Rect",
  id,
  part: id,
  role: "group",
  ...box,
  radius: Math.min(radius, box.width / 2, box.height / 2),
  paint
})
const Picture = (id: string, box: Box, href: string, opacity = 1): Mark => ({
  _tag: "Image",
  id,
  part: id,
  role: "group",
  ...box,
  href,
  radius: Math.min(5, box.width / 2, box.height / 2),
  ...(opacity < 1 && { paint: { opacity } })
})
const Line = (id: string, points: ReadonlyArray<Scene.Point>, paint: Scene.Paint): Mark => ({
  _tag: "Path",
  id,
  part: id,
  role: "edge",
  outline: Scene.polyline(points),
  paint: { fill: "none", ...paint }
})
const Words = (
  id: string,
  { x, y }: Scene.Point,
  text: string,
  options: {
    readonly size: number
    readonly fill?: string
    readonly weight?: number
    readonly anchor?: "start" | "middle" | "end"
    readonly opacity?: number
  }
): Mark => ({
  _tag: "Text",
  id,
  part: id,
  role: "label",
  x,
  y,
  lines: [text],
  // Given a width, a browser would stretch the text to it.
  widths: [0],
  font: { family: "Recursive", size: options.size, weight: options.weight ?? 400 },
  anchor: options.anchor ?? "start",
  paint: { fill: options.fill ?? "text", ...(options.opacity !== undefined && { opacity: options.opacity }) }
})

const middleOf = ({ height, width, x, y }: Box, size: number): Scene.Point => ({
  x: x + width / 2,
  y: y + height / 2 + size * 0.36
})

export interface Moment {
  readonly story: Story
  /** In milliseconds since the program began, or none for a run that is over. */
  readonly now: Option.Option<number>
  readonly cables: ReadonlyArray<boolean>
  /** Whether things are to be where they go at once. */
  readonly isStill: boolean
}

/** What is where at a moment. */
const layOf = (shape: Shape, { isStill, now, story }: Moment) => {
  const { bands, isAcross, slots, time } = shape
  const last = lastOf(story)
  const at = Option.getOrElse(now, () => last + flight)
  /** How far something is that set out at a time. */
  const way = (since: number): number => (isStill ? 1 : ease((at - since) / flight))
  const lanes = Array.map(story.lanes, (lane, server) => ({ lane, server, spans: spansOf(lane, server, at) }))
  const end = Array.reduce(
    Array.flatMap(lanes, ({ spans }) => spans),
    Option.isSome(now) ? at : last,
    (latest, { to }) => Math.max(latest, to)
  )
  const scale = time.size / Math.max(usual, end * 1.02)
  const along = (each: number): number => time.start + each * scale
  /** A box from one time to another, over a part of a server's band. */
  const box = (server: number, from: number, to: number, inset: number, size: number): Box => {
    const across = bands.start + server * (bands.size + bands.gap) + inset
    const [start, length] = [along(from), Math.max(1, (to - from) * scale)]
    return isAcross
      ? { x: start, y: across, width: length, height: size }
      : { x: across, y: start, width: size, height: length }
  }
  const slot = (prompt: number): Box => ({
    x: slots.x + (prompt % slots.columns) * (slots.width + slots.gap),
    y: slots.y + Math.floor(prompt / slots.columns) * (slots.height + slots.gap),
    width: slots.width,
    height: slots.height
  })
  return { at, last, lanes, scale, along, box, slot, way }
}
type Lay = ReturnType<typeof layOf>

/** Air between one block and the next, in the drawing's pixels. */
const air = 2.5
const inset = 6

const partsOf = (shape: Shape, { box, scale }: Lay, server: number, { block, draws, from, to }: Span) => {
  const size = shape.picture
  return {
    load: block.loads ? Option.some(box(server, from, draws - air / scale, inset, size)) : Option.none(),
    tile: box(server, draws, to - air / scale, inset, size),
    // What has to be loaded is said where that begins.
    label: ((each: Box): Scene.Point =>
      shape.isAcross
        ? { x: each.x + 1, y: each.y + size + shape.text + 3 }
        : { x: each.x + size + 5, y: each.y + shape.text })(box(server, from, to, inset, size))
  }
}

const blockMarks = (shape: Shape, lay: Lay, server: number, span: Span): ReadonlyArray<Mark> => {
  const { block } = span
  const id = `prompts/${block.prompt}`
  const order = Array.get(orders, block.prompt)
  const { label, load, tile } = partsOf(shape, lay, server, span)
  const share = lay.way(block.took)
  const isDrawn = Option.isSome(block.finished)
  const place = onTheWay(lay.slot(block.prompt), tile, share)
  const arrived = share < 1 ? { opacity: share } : {}
  return [
    ...Array.fromOption(
      Option.map(load, (each) =>
        Rect(`${id}/load`, each, { fill: `loading-${shape.form}`, stroke: "line", strokeWidth: 1, ...arrived })
      )
    ),
    Rect(`${id}/tile`, place, { fill: "tile", stroke: "line", strokeWidth: 1 }),
    ...(block.step > 0 || isDrawn
      ? [Picture(`${id}/picture`, place, pictureOf(block.prompt))]
      : Array.fromOption(
          Option.map(order, ({ word }) =>
            Words(`${id}/word`, middleOf(place, shape.text), word, {
              size: shape.text,
              fill: "soft",
              anchor: "middle"
            })
          )
        )),
    ...(block.step > 0 && block.step < steps
      ? [Picture(`${id}/noise`, place, "/pictures/small/noise.webp", (1 - block.step / steps) ** 1.15)]
      : []),
    ...Array.fromOption(
      Option.flatMap(order, ({ model }) => {
        const words = block.loads && shape.isAcross ? `loads ${model}` : model
        const { height, width } = shape.isAcross
          ? { width: words.length * shape.text * 0.6, height: 0 }
          : { width: 0, height: shape.text }
        const whole = lay.box(server, span.from, span.to, 0, 0)
        return Option.liftPredicate(
          Words(`${id}/model`, label, words, { size: shape.text, fill: "soft", ...arrived }),
          () => whole.width >= width && whole.height >= height
        )
      })
    )
  ]
}

/** The program's own copies: empty at first, and its pictures as they come back. */
const slotMarks = (shape: Shape, lay: Lay, story: Story): ReadonlyArray<Mark> => {
  const placed = new Map(
    Array.flatMap(lay.lanes, ({ server, spans }) =>
      Array.map(spans, (span) => [span.block.prompt, partsOf(shape, lay, server, span).tile] as const)
    )
  )
  const marks = Array.map(orders, ({ word }, prompt) => {
    const id = `slots/${prompt}`
    const slot = lay.slot(prompt)
    const isAsked = Option.isSome(Option.flatten(Array.get(story.asked, prompt)))
    const back = Option.match(Option.flatten(Array.get(story.got, prompt)), {
      onNone: () => 0,
      onSome: (got) => lay.way(got)
    })
    const from = Option.getOrElse(Option.fromUndefinedOr(placed.get(prompt)), () => slot)
    return {
      still: [
        Rect(id, slot, { fill: "none", stroke: "line", strokeWidth: 1, dash: [3, 4], opacity: isAsked ? 0.45 : 1 }),
        Words(`${id}/word`, middleOf(slot, shape.text), word, {
          size: shape.text,
          fill: "soft",
          anchor: "middle",
          opacity: isAsked ? 0.45 : 1
        })
      ],
      moving: back > 0 ? [Picture(`${id}/picture`, onTheWay(from, slot, back), pictureOf(prompt))] : []
    }
  })
  return [...Array.flatMap(marks, ({ still }) => still), ...Array.flatMap(marks, ({ moving }) => moving)]
}

const outageMarks = (shape: Shape, lay: Lay, { outages }: Lane, server: number): ReadonlyArray<Mark> =>
  Array.flatMap(outages, ({ from, to }, index) => {
    const field = lay.box(
      server,
      from,
      Option.getOrElse(to, () => lay.at),
      0,
      shape.bands.size
    )
    return [Rect(`outages/${server}/${index}`, field, { fill: `gone-${shape.form}` }, 0)]
  })

/** The cables' plugs, in their servers or next to them. */
const cableMarks = (shape: Shape, cables: ReadonlyArray<boolean>): ReadonlyArray<Mark> =>
  Array.flatMap(cables, (isIn, server) => {
    const { bands, isAcross, program } = shape
    const across = bands.start + server * (bands.size + bands.gap) + bands.size / 2
    const paint = { stroke: isIn ? "soft" : "danger", strokeWidth: 2.5, cap: "round" } as const
    const plug = { long: 11, thick: 9 }
    const end = bands.from - (isIn ? plug.long - 3 : plug.long + 9)
    if (isAcross) {
      const trunk = 26 - server * 8
      const y = isIn ? across : across + 5
      return [
        Line(
          `cables/${server}`,
          [
            { x: trunk, y: program.height },
            { x: trunk, y: across - 6 },
            { x: trunk + 2, y: across - 2 },
            { x: trunk + 6, y: isIn ? across : across + 3 },
            { x: Math.max(end, trunk + 7), y }
          ],
          paint
        ),
        Rect(
          `cables/${server}/plug`,
          { x: end, y: y - plug.thick / 2, width: plug.long, height: plug.thick },
          { fill: isIn ? "soft" : "danger" },
          2.5
        )
      ]
    }
    const x = isIn ? across : across + 5
    return [
      Line(
        `cables/${server}`,
        [
          { x: across, y: program.height },
          { x: across, y: program.height + 5 },
          { x: isIn ? across : across + 3, y: Math.max(program.height + 6, end - 2) },
          { x, y: end }
        ],
        paint
      ),
      Rect(
        `cables/${server}/plug`,
        { x: x - plug.thick / 2, y: end, width: plug.thick, height: plug.long },
        { fill: isIn ? "soft" : "danger" },
        2.5
      )
    ]
  })

/** Every two seconds, and on a run that takes longer as many as there is room for. */
const tickMarks = (shape: Shape, { along, scale }: Lay, head: number): ReadonlyArray<Mark> => {
  const { bands, height, isAcross, text, time, width } = shape
  // The playhead has the time on it, which would be over a label next to it.
  const isFree = (at: number): boolean =>
    isAcross ? at < width - 30 && (at < along(head) - 60 || at > along(head) + 24) : at < height - 12
  const room = time.size / scale
  const every = Option.getOrElse(
    Array.findFirst([2000, 5000, 10_000, 30_000, 60_000], (each) => room / each < 8),
    () => 120_000
  )
  const far = bands.start + 3 * bands.size + 2 * bands.gap
  return Array.flatMap(
    Array.makeBy(Math.floor(room / every) + 1, (index) => index * every),
    (each) => {
      const at = along(each)
      const label = `${each / 1000} s`
      return isAcross
        ? [
            Line(
              `ticks/${each}`,
              [
                { x: at, y: bands.start },
                { x: at, y: far }
              ],
              { stroke: "faint", strokeWidth: 1 }
            ),
            ...(isFree(at)
              ? [Words(`ticks/${each}/label`, { x: at, y: far + 19 }, label, { size: text, fill: "soft" })]
              : [])
          ]
        : [
            Line(
              `ticks/${each}`,
              [
                { x: bands.start, y: at },
                { x: far, y: at }
              ],
              { stroke: "faint", strokeWidth: 1 }
            ),
            ...(isFree(at)
              ? [Words(`ticks/${each}/label`, { x: 0, y: at + 9 }, label, { size: text - 1, fill: "soft" })]
              : [])
          ]
    }
  )
}

/** Now, or where a run that is over ended. */
const headAt = ({ at, last }: Lay, story: Story): number => (isDone(story) ? Math.min(at, last) : at)

const playhead = (shape: Shape, lay: Lay, time: number): ReadonlyArray<Mark> => {
  const { bands, isAcross, text } = shape
  const at = lay.along(time)
  const far = bands.start + 3 * bands.size + 2 * bands.gap
  const paint = { stroke: "text", strokeWidth: 1.5 }
  const label = `${(time / 1000).toFixed(1)} s`
  return isAcross
    ? [
        Line(
          "now",
          [
            { x: at, y: bands.start - 6 },
            { x: at, y: far + 4 }
          ],
          paint
        ),
        Rect("now/ground", { x: at - 22, y: far + 5, width: 44, height: 20 }, { fill: "text" }),
        Words("now/label", { x: at, y: far + 19.5 }, label, {
          size: text,
          weight: 650,
          fill: "#1b1b1b",
          anchor: "middle"
        })
      ]
    : [
        Line(
          "now",
          [
            { x: bands.start - 3, y: at },
            { x: far, y: at }
          ],
          paint
        ),
        Rect("now/ground", { x: far - 34, y: at, width: 34, height: 16 }, { fill: "text" }, 3),
        Words("now/label", { x: far - 17, y: at + 12 }, label, {
          size: text - 1,
          weight: 650,
          fill: "#1b1b1b",
          anchor: "middle"
        })
      ]
}

export const sceneOf = (form: Form, moment: Moment): Scene.Scene => {
  const shape: Shape = forms[form]
  const lay = layOf(shape, moment)
  const head = headAt(lay, moment.story)
  const { bands, isAcross, program, time } = shape
  const bandOf = (server: number): Box => {
    const across = bands.start + server * (bands.size + bands.gap)
    const long = time.start + time.size + inset - bands.from
    return isAcross
      ? { x: bands.from, y: across, width: long, height: bands.size }
      : { x: across, y: bands.from, width: bands.size, height: long }
  }
  return Scene.modify(Scene.empty(shape.width, shape.height), () => ({
    type: "pool",
    title: "Prompts on three servers",
    palette,
    defs: { fills: fillsOf(form) },
    marks: [
      Rect("program", program, { fill: "band" }, 9),
      ...Array.map(lay.lanes, ({ server }) => Rect(`bands/${server}`, bandOf(server), { fill: "band" }, 9)),
      ...tickMarks(shape, lay, head),
      ...Array.flatMap(lay.lanes, ({ lane, server }) => outageMarks(shape, lay, lane, server)),
      ...cableMarks(shape, moment.cables),
      ...Array.flatMap(lay.lanes, ({ server, spans }) =>
        Array.flatMap(spans, (span) => blockMarks(shape, lay, server, span))
      ),
      ...slotMarks(shape, lay, moment.story),
      ...playhead(shape, lay, head)
    ]
  }))
}
