/** Draws what a program and ComfyUI say to each other: a line for each thing that is said, and how long a prompt is there. */
import { Array, Number, Option, String } from "effect"
import type { Scene } from "effect-diagram"
import { bare, Cross, type Ink, Lines, type Marks, Picture, Rect, widthOf, Words } from "../diagram/shapes.ts"
import type { Line, Stay, Talk } from "./talking.ts"

interface Room {
  readonly width: number
  /** Of the type. */
  readonly size: number
  readonly row: number
  /** How wide ComfyUI's part is, on the right. */
  readonly comfy: number
  /** Where its words begin, unless they end at its part. */
  readonly column: Option.Option<number>
}

/** Below this a phone scales it. */
const narrowest = 340
const roomFor = (width: number): Room => {
  if (width < 460) {
    return { width: Math.max(width, narrowest), size: 11.5, row: 25, comfy: 48, column: Option.none() }
  }
  const comfy = 76
  return { width, size: 13, row: 26, comfy, column: Option.some(width - comfy - 152) }
}

const pad = 20
const head = 30
const foot = 10

export const heightFor = (width: number, lines: number): number => head + foot + roomFor(width).row * lines

/** How far something is that began then, from 0 to 1. */
const shareOf = (now: number, from: number, takes: number): number =>
  Number.clamp((now - from) / takes, { minimum: 0, maximum: 1 })

const Head = (id: string, x: number, y: number, to: 1 | -1, look: { readonly stroke: Ink; readonly opacity: number }) =>
  Lines(
    id,
    [
      [
        { x: x - 4.5 * to, y: y - 4 },
        { x, y },
        { x: x - 4.5 * to, y: y + 4 }
      ]
    ],
    look
  )

/** Words with nothing of what is behind them. */
const Said = (
  id: string,
  x: number,
  y: number,
  text: string,
  options: { ink: Ink; size: number; opacity: number; isOut: boolean }
) => {
  const { ink, isOut, opacity, size } = options
  const wide = widthOf(text, size)
  return [
    ...(isOut
      ? [
          Rect(
            `${id} plate`,
            { x: x - 6, y: y - 9, width: wide + 12, height: 18 },
            { fill: "ground", radius: 4, opacity }
          )
        ]
      : []),
    Words(id, { x, y: y + size * 0.35 }, text, { size, fill: ink, opacity })
  ]
}

const LineOf = (room: Room, line: Line, index: number, now: number): Marks => {
  const { asks, at, isAside, isLost, isOut, tells, toldAt } = line
  const { column, comfy, size } = room
  const y = head + room.row * (index + 0.5)
  const right = room.width - comfy - 10
  const shows = shareOf(now, at, 120)
  const answered = shareOf(now, toldAt, 120)
  const goes = shareOf(now, at, 260)
  const told = tells ?? ""
  const from = Option.match(column, {
    onNone: () => right - widthOf(told, size),
    // What is too long for its place begins sooner.
    onSome: (x) => Math.min(x, right - widthOf(told, size))
  })
  const ink = { stroke: isLost ? "wrong" : "quiet", opacity: shows } as const
  const words = [
    ...(asks === null ? [] : Said(`${index} asks`, pad, y, asks, { ink: "words", size, opacity: shows, isOut })),
    ...(tells === null
      ? []
      : Said(`${index} tells`, from, y, told, {
          ink: isLost ? "quiet" : "words",
          size,
          opacity: asks === null ? shows : answered,
          isOut
        }))
  ]
  if (isAside) {
    return words
  }
  // From the words of one to the other side, or to the answer.
  const start = asks === null ? from - 9 : pad + widthOf(asks, size) + 9
  const whole = asks === null ? pad : tells === null && Option.isNone(column) ? right : from - 9
  const end = isLost ? start + (whole - start) * 0.55 : whole
  const to = start < end ? 1 : -1
  const reached = start + (end - start) * goes
  return [
    ...words,
    ...(Math.abs(end - start) < 14
      ? []
      : [
          Lines(
            `${index} way`,
            [
              [
                { x: start, y },
                { x: reached, y }
              ]
            ],
            ink
          )
        ]),
    isLost
      ? Cross(`${index} lost`, { x: end + 8 * to, y }, { opacity: shareOf(now, at + 200, 80) })
      : Head(`${index} head`, reached, y, to, ink)
  ]
}

const smallOf = (picture: string): string => String.replace(String.replace(picture, "/pictures/", "small/"), /^\//, "")

/** In which lane each prompt is: the first that is free by then, so that there are no more than prompts at once. */
const lanesFor = (stays: ReadonlyArray<Stay>): ReadonlyArray<number> =>
  Array.mapAccum(stays, Array.empty<number>(), (ends: ReadonlyArray<number>, { from, to }) => {
    const lane = Option.getOrElse(
      Array.findFirstIndex(ends, (end) => end < from),
      () => ends.length
    )
    const end = to ?? Infinity
    return [lane === ends.length ? [...ends, end] : Array.map(ends, (each, at) => (at === lane ? end : each)), lane]
  })[1]

/** On ComfyUI's side: hollow while the prompt waits, and solid while it runs. */
const StayOf = (
  room: Room,
  stay: Stay,
  index: number,
  { lane, lanes, last }: { readonly lane: number; readonly lanes: number; readonly last: number }
): Marks => {
  const { from, isDone, picture, runs, to } = stay
  const id = `stay ${index}`
  const x = room.width - room.comfy / 2 + (lane - (lanes - 1) / 2) * 26
  const at = (line: number) => head + room.row * (line + 0.5)
  const [top, bottom] = [at(from) - 6, at(to ?? last) + (to === null ? room.row / 2 : 6)]
  const started = runs === null ? bottom : at(runs) - 6
  const side = room.comfy > 60 ? 30 : 26
  return [
    Rect(
      `${id} waits`,
      { x: x - 4, y: top, width: 8, height: Math.max(8, bottom - top) },
      { stroke: "dim", wide: 1.25, radius: 4, opacity: started > top ? 1 : 0 }
    ),
    Rect(
      `${id} runs`,
      { x: x - 4, y: started, width: 8, height: Math.max(8, bottom - started) },
      { fill: "bright", radius: 4, opacity: runs === null ? 0 : 1 }
    ),
    ...(to === null
      ? []
      : isDone
        ? [
            Picture(
              `${id} made`,
              { x: x - side / 2, y: at(to) - side / 2, width: side, height: side },
              smallOf(picture)
            )
          ]
        : [Cross(`${id} ends`, { x, y: at(to) + 14 }, { stroke: "alarm" })])
  ]
}

/** The lines without a way between the two. */
const outagesIn = (lines: ReadonlyArray<Line>): ReadonlyArray<readonly [from: number, to: number]> =>
  Array.reduce(lines, Array.empty<readonly [from: number, to: number]>(), (all, { isOut }, index) => {
    const last = Array.last(all)
    return !isOut
      ? all
      : Option.match(
          Option.filter(last, ([, to]) => to === index - 1),
          {
            onNone: () => [...all, [index, index] as const],
            onSome: ([from]) => [...Array.dropRight(all, 1), [from, index] as const]
          }
        )
  })

export interface Shown {
  /** Where the run is. All is said by the end. */
  readonly at: number
  /** How many lines there is room for. */
  readonly lines: number
  readonly width: number
}

export const talkScene = ({ lines, stays }: Talk, shown: Shown): Scene.Scene => {
  const room = roomFor(shown.width)
  const side = room.width - room.comfy
  const lanes = lanesFor(stays)
  const last = Math.max(0, lines.length - 1)
  const height = heightFor(shown.width, Math.max(shown.lines, lines.length))
  return bare({ width: room.width, height }, "What a program and ComfyUI say to each other", [
    ...Array.flatMap(outagesIn(lines), ([from, to], index) => {
      const [top, tall] = [head + room.row * from, room.row * (to - from + 1)]
      return [
        Rect(`out ${index}`, { x: 0, y: top, width: side, height: tall }, { fill: "out", radius: 0 }),
        Rect(`out ${index} top`, { x: 0, y: top, width: side, height: 1.5 }, { fill: "wrong", radius: 0 }),
        Rect(`out ${index} end`, { x: 0, y: top + tall - 1.5, width: side, height: 1.5 }, { fill: "wrong", radius: 0 })
      ]
    }),
    Rect("comfy", { x: side, y: 0, width: room.comfy, height }, { fill: "night", radius: 0 }),
    Words("you", { x: pad, y: 19 }, "Your program", { size: room.size - 1, fill: "quiet" }),
    Words("it", { x: side + room.comfy / 2, y: 19 }, "ComfyUI", {
      size: room.size - (room.comfy > 60 ? 1 : 1.5),
      fill: "bright",
      anchor: "middle"
    }),
    ...Array.flatMap(Array.zip(stays, lanes), ([stay, lane], index) =>
      StayOf(room, stay, index, { lane, lanes: Math.max(...lanes) + 1, last })
    ),
    ...Array.flatMap(lines, (line, index) => LineOf(room, line, index, shown.at))
  ])
}
