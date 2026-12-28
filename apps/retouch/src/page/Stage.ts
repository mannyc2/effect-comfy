/**
 * A canvas that shows the photo at one spot, with a try laid in, and hears what
 * the pointer does on it.
 *
 * @since 0.0.0
 */
import { Array, Effect, Option, Queue, Record, Schema, Stream } from "effect"
import { Component, Mount, UiSchema } from "effect/ui"
import type { Gesture } from "../picture/Picture.ts"
import { SAME } from "./Bench.ts"
import { Studio } from "./Studio.ts"

/**
 * A rectangle in the photo's pixels.
 *
 * @since 0.0.0
 * @category models
 */
export const Box = Schema.Struct({ x: Schema.Finite, y: Schema.Finite, width: Schema.Finite, height: Schema.Finite })

/**
 * @since 0.0.0
 * @category models
 */
export type Box = typeof Box.Type

/**
 * What is in the middle of a canvas, and how many of its own pixels one of the
 * photo's takes. Every canvas that shows the same look shows the same spot.
 *
 * @since 0.0.0
 * @category models
 */
export const Look = Schema.Struct({ x: Schema.Finite, y: Schema.Finite, zoom: Schema.Finite })

/**
 * @since 0.0.0
 * @category models
 */
export type Look = typeof Look.Type

/**
 * A picture of the studio's, by name, and where in the photo it goes.
 *
 * @since 0.0.0
 * @category models
 */
export const Layer = Schema.Struct({ name: Schema.String, box: Box })

/**
 * What a canvas shows.
 *
 * - `fit`: shown whole when `look` is null.
 * - `fills`: whether the photo fills the canvas instead, as long as all of `at` stays in view.
 * - `at`: the part's box. What the page says about it (`.say`) is put where it covers the least of it.
 * - `patch`: laid over the photo. While a press lasts, the photo alone shows.
 * - `alone`: whether there is plain grey under the patch, in place of the photo.
 * - `sketch`: a try that is still being drawn, shown only where the photo changes.
 * - `quiet`: whether what stays as it is, is grey.
 * - `around`: whether that is what the lines go around. Otherwise it is everything else.
 * - `outline`: whether the part's edge is drawn.
 * - `marks`: places to ring.
 * - `points`: whether the pointer marks the part, or moves the picture.
 *
 * @since 0.0.0
 * @category models
 */
export const Scene = Schema.Struct({
  fit: Box,
  fills: Schema.Boolean,
  at: Box,
  look: Schema.NullOr(Look),
  patch: Schema.NullOr(Layer),
  alone: Schema.Boolean,
  sketch: Schema.NullOr(Layer),
  quiet: Schema.Boolean,
  around: Schema.Boolean,
  lines: Schema.Array(Schema.Array(Schema.Finite)),
  outline: Schema.Boolean,
  marks: Schema.Array(Box),
  points: Schema.Boolean,
  takes: Schema.Boolean
})

/**
 * @since 0.0.0
 * @category models
 */
export type Scene = typeof Scene.Type

/**
 * What the pointer did.
 *
 * - `Marked`: a tap, a rub or a loop, in the photo's pixels.
 * - `Moved`: the picture was moved or enlarged. No look is how it was at first.
 * - `Pressed`: a short press, on a canvas that doesn't mark.
 *
 * @since 0.0.0
 * @category models
 */
export const StageEvent = UiSchema.TaggedEnum({
  Marked: {
    kind: Schema.Literals(["tap", "rub", "loop"]),
    take: Schema.Boolean,
    points: Schema.Array(Schema.Tuple([Schema.Finite, Schema.Finite])),
    radius: Schema.Finite
  },
  Moved: { look: Schema.NullOr(Look) },
  Pressed: {}
})

/**
 * @since 0.0.0
 * @category models
 */
export type StageEvent = typeof StageEvent.Type

/**
 * A place in a canvas, in its own pixels.
 *
 * @since 0.0.0
 * @category models
 */
export type Point = readonly [x: number, y: number]

// In the canvas's own pixels as the person sees them.
const BRUSH = 13
const TAP = 5
const HOLD = 160

const MARK = "#ff2f92"

const ARROWS: Readonly<Record<string, Point>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1]
}

// The height of what is said below each picture, and of the strip below them all when they leave no place free.
const BAR = 54
const STRIP = 76

// The height of the buttons at the top of the photo.
const TOOLS = 46

// How close a picture can be looked at.
const CLOSEST = 8

// The room between the words and what they stay clear of, and how wide they are: at most, when they are set as on
// a phone, and at least.
const ROOM = 16
const WIDE = 520
const SLIM = 440
const LEAST = 340

type Size = { readonly width: number; readonly height: number }

/**
 * A canvas, the photo in it, and how the photo is looked at there at first.
 *
 * @since 0.0.0
 * @category models
 */
export type Frame = { readonly stage: Size; readonly photo: Size; readonly first: Look }

// As near the wanted middle as it can be with the photo filling the room, or else the photo's own middle.
const middle = (wanted: number, room: number, length: number) =>
  room >= length ? length / 2 : Math.min(length - room / 2, Math.max(room / 2, wanted))

const frameOf = ({ at, fills, fit }: Scene, stage: Size, photo: Size = fit): Frame => {
  const { height, width } = stage
  const whole = Math.min(width / fit.width, height / fit.height)
  const filled = Math.max(width / photo.width, height / photo.height)
  const zoom = fills ? Math.max(whole, Math.min(filled, width / at.width, height / at.height)) : whole
  return {
    stage,
    photo,
    first: {
      x: middle(fit.x + fit.width / 2, width / zoom, photo.width),
      y: middle(fit.y + fit.height / 2, height / zoom, photo.height),
      zoom
    }
  }
}

/**
 * The look nearest to `look` that leaves the photo in its frame: never smaller
 * than at first, and closer up never past the photo's edge.
 *
 * @since 0.0.0
 * @category reading
 */
export const within = ({ first, photo, stage }: Frame, { x, y, zoom }: Look): Look =>
  zoom <= first.zoom
    ? first
    : { x: middle(x, stage.width / zoom, photo.width), y: middle(y, stage.height / zoom, photo.height), zoom }

/**
 * How the photo is looked at once what was at `from` in the canvas is at `to`,
 * and `by` times as large.
 *
 * @since 0.0.0
 * @category reading
 */
export const carry = (frame: Frame, look: Look, from: Point, to: Point, by = 1): Look => {
  const { first, stage } = frame
  const zoom = Math.min(Math.max(CLOSEST, first.zoom * 2), look.zoom * by)
  const along = (start: number, one: number, other: number, room: number) =>
    start + (one - room / 2) / look.zoom - (other - room / 2) / zoom
  const [x, y] = [along(look.x, from[0], to[0], stage.width), along(look.y, from[1], to[1], stage.height)]
  if (by >= 1 || zoom <= first.zoom) {
    return within(frame, { x, y, zoom })
  }
  // On the way out it comes back to where it was at first bit by bit, so that it doesn't jump there at the end.
  const back = Math.min(1, (zoom / first.zoom - 1) / Math.min(0.5, look.zoom / first.zoom - 1))
  return within(frame, { x: first.x + (x - first.x) * back, y: first.y + (y - first.y) * back, zoom })
}

const lookAt = (scene: Scene, frame: Frame): Look => (scene.look === null ? frame.first : within(frame, scene.look))

// Where something in the photo's pixels is in the canvas.
const onStage = ({ stage }: Frame, look: Look, { height, width, x, y }: Box): Box => ({
  x: (x - look.x) * look.zoom + stage.width / 2,
  y: (y - look.y) * look.zoom + stage.height / 2,
  width: width * look.zoom,
  height: height * look.zoom
})

const shared = (one: number, length: number, other: number, room: number) =>
  Math.max(0, Math.min(one + length, other + room) - Math.max(one, other))

/**
 * How wide the words can be in the empty space beside the photo, or null when
 * there is too little of it. A photo narrower than its canvas is in the middle,
 * so there is as much on both sides.
 *
 * @since 0.0.0
 * @category reading
 */
export const roomBeside = (photo: Box): number | null => {
  const room = Math.floor(photo.x) - ROOM * 2
  return room < LEAST ? null : Math.min(WIDE, room)
}

/**
 * Where to put the words about `part`, so that they hide the least of it: in the
 * empty space beside the photo when they fit there, on the side that is nearer.
 * Otherwise below the part when they fit there, then beside it, where they hide
 * less of what is around it than above it, or in a corner.
 *
 * @since 0.0.0
 * @category reading
 */
export const beside = (part: Box, photo: Box, { height: high, width: wide }: Size, { height, width }: Size): Point => {
  const [centerX, centerY] = [part.x + part.width / 2 - wide / 2, part.y + part.height / 2 - high / 2]
  const [right, foot] = [Math.max(0, width - wide), Math.max(TOOLS, height - high)]
  const inside = ([left, top]: Point): Point => [
    Math.round(Math.min(right, Math.max(0, left))),
    Math.round(Math.min(foot, Math.max(TOOLS, top)))
  ]
  const [before, after] = [part.x - photo.x, photo.x + photo.width - part.x - part.width]
  if (photo.x >= wide + ROOM) {
    return inside([before < after ? photo.x - ROOM - wide : photo.x + photo.width + ROOM, centerY])
  }
  const places = Array.map(
    [
      [centerX, part.y + part.height + ROOM],
      [part.x + part.width + ROOM, centerY],
      [part.x - ROOM - wide, centerY],
      [centerX, part.y - ROOM - high],
      [0, foot],
      [right, foot],
      [0, TOOLS],
      [right, TOOLS]
    ] as const,
    (place) => inside(place)
  )
  const hidden = ([left, top]: Point) => shared(left, wide, part.x, part.width) * shared(top, high, part.y, part.height)
  let best = places[0]
  for (const place of places) {
    // A little less hidden isn't worth being further away.
    if (hidden(place) < hidden(best) * 0.8) {
      best = place
    }
  }
  return best
}

// Where one finger scrolls the page, two would too.
const keepsStill = (event: TouchEvent) => {
  if (event.touches.length > 1 && event.cancelable) {
    event.preventDefault()
  }
}

const pathOf = (lines: Scene["lines"]) => {
  const path = new Path2D()
  for (const line of lines) {
    for (let i = 0; i < line.length; i += 2) {
      if (i === 0) {
        path.moveTo(line[0]!, line[1]!)
      } else {
        path.lineTo(line[i]!, line[i + 1]!)
      }
    }
    path.closePath()
  }
  return path
}

const lengthOf = (points: ReadonlyArray<Point>) => {
  let length = 0
  for (let i = 1; i < points.length; i++) {
    length += Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1])
  }
  return length
}

const areaOf = (points: ReadonlyArray<Point>) => {
  let twice = 0
  for (let i = 0; i < points.length; i++) {
    const [x, y] = points[i]!
    const [nextX, nextY] = points[(i + 1) % points.length]!
    twice += x * nextY - nextX * y
  }
  return Math.abs(twice) / 2
}

// A line drawn around something ends near where it began and has room inside. Anything else is a rub.
const kindOf = (points: ReadonlyArray<Point>): Gesture["kind"] => {
  const length = lengthOf(points)
  if (length < TAP) {
    return "tap"
  }
  const [first, last] = [points[0]!, points.at(-1)!]
  const gap = Math.hypot(last[0] - first[0], last[1] - first[1])
  return gap < length * 0.22 && areaOf(points) > BRUSH * length * 0.9 ? "loop" : "rub"
}

// The point between two fingers, and how far apart they are.
const spanOf = ([x, y]: Point, [otherX, otherY]: Point): { readonly between: Point; readonly apart: number } => ({
  between: [(x + otherX) / 2, (y + otherY) / 2],
  apart: Math.max(1, Math.hypot(otherX - x, otherY - y))
})

/**
 * Draws a scene on a canvas and tells what the pointer did there. It draws
 * again when the scene or one of its pictures changes, or the canvas's size.
 *
 * @since 0.0.0
 * @category mounts
 */
export const ShowScene = Mount.makeStream(
  "ShowScene",
  { args: { scene: Scene } },
  (canvas: HTMLCanvasElement, first, changes) =>
    Stream.callback<StageEvent, never, Studio>(
      Effect.fnUntraced(function* (queue) {
        const studio = yield* Studio
        const context = canvas.getContext("2d", { alpha: false })!
        let scene = first.scene
        let path = pathOf(scene.lines)
        let drawing: Array<Point> = []
        let taking = true
        let held = false
        let asked = 0

        const size = () => ({ width: canvas.clientWidth, height: canvas.clientHeight })
        const frame = () => frameOf(scene, size(), studio.look("photo"))
        // The look that was sent and hasn't come back with the scene yet.
        let sent: Look | undefined
        const looking = () => sent ?? lookAt(scene, frame())

        // While the part, the photo and the canvas stay where they are, so do the words: they change as someone types,
        // and are only moved when they would grow out of the canvas.
        let put: { readonly by: string; readonly at: Point } | undefined
        const putWords = (says: HTMLElement, part: Box, photo: Box) => {
          const stage = size()
          const wide = roomBeside(photo)
          says.toggleAttribute("data-slim", wide !== null && wide < SLIM)
          says.style.setProperty("--say-wide", `${wide ?? WIDE}px`)
          const by = Array.join(
            Array.map([...Record.values(part), ...Record.values(photo), stage.width, stage.height], (n) => `${n}`),
            " "
          )
          const words = { width: says.offsetWidth, height: says.offsetHeight }
          const [left, top] = put?.by === by ? put.at : beside(part, photo, words, stage)
          put = { by, at: [left, Math.max(TOOLS, Math.min(top, stage.height - words.height))] }
          says.style.setProperty("--say-x", `${put.at[0]}px`)
          says.style.setProperty("--say-y", `${put.at[1]}px`)
        }
        const draw = () => {
          asked = 0
          const { height, width } = size()
          const photo = studio.look("photo")
          const ratio = window.devicePixelRatio
          const [wide, high] = [Math.round(width * ratio), Math.round(height * ratio)]
          if (canvas.width !== wide || canvas.height !== high) {
            canvas.width = wide
            canvas.height = high
          }
          context.setTransform(1, 0, 0, 1, 0, 0)
          context.fillStyle = getComputedStyle(canvas).backgroundColor
          context.fillRect(0, 0, wide, high)
          if (photo === undefined || width === 0) {
            return
          }
          const fresh = frame()
          const look = lookAt(scene, fresh)
          const { x, y, zoom } = look
          const scale = zoom * ratio
          // Closer up a finger moves the picture. Until then it scrolls the page, where that is longer than the screen.
          canvas.toggleAttribute("data-close", zoom > fresh.first.zoom)
          const says = canvas.parentElement?.querySelector<HTMLElement>(".say")
          if (says !== null && says !== undefined) {
            sizes.observe(says)
            const all = { x: 0, y: 0, width: photo.width, height: photo.height }
            putWords(says, onStage(fresh, look, scene.at), onStage(fresh, look, all))
          }
          context.setTransform(scale, 0, 0, scale, wide / 2 - x * scale, high / 2 - y * scale)
          context.imageSmoothingEnabled = scale < 2.5
          context.imageSmoothingQuality = "high"
          if (scene.alone && !held) {
            context.fillStyle = `rgb(${SAME} ${SAME} ${SAME})`
            context.fillRect(0, 0, photo.width, photo.height)
          } else {
            context.drawImage(photo, 0, 0)
          }
          const changing = new Path2D(path)
          if (scene.around) {
            changing.rect(0, 0, photo.width, photo.height)
          }
          if (scene.quiet) {
            context.save()
            context.globalCompositeOperation = "saturation"
            context.fillStyle = "#808080"
            context.fillRect(0, 0, photo.width, photo.height)
            context.globalCompositeOperation = "source-over"
            context.fillStyle = "rgb(140 140 140 / 0.45)"
            context.fillRect(0, 0, photo.width, photo.height)
            context.clip(changing, "evenodd")
            context.drawImage(photo, 0, 0)
            context.restore()
          }
          const patch = scene.patch !== null && !held ? studio.look(scene.patch.name) : undefined
          if (patch !== undefined && scene.patch !== null) {
            const { box } = scene.patch
            context.drawImage(patch, box.x, box.y, box.width, box.height)
          }
          const sketch = scene.sketch === null || held ? undefined : studio.look(scene.sketch.name)
          if (sketch !== undefined && scene.sketch !== null) {
            const { box } = scene.sketch
            context.save()
            context.clip(changing, "evenodd")
            context.imageSmoothingEnabled = true
            context.drawImage(sketch, box.x, box.y, box.width, box.height)
            context.restore()
          }
          if (scene.outline) {
            context.lineJoin = "round"
            context.lineWidth = 3 / zoom
            context.strokeStyle = "rgb(0 0 0 / 0.55)"
            context.stroke(path)
            context.lineWidth = 1.5 / zoom
            context.strokeStyle = "#fff"
            context.stroke(path)
          }
          for (const { height: tall, width: broad, x: left, y: top } of held ? [] : scene.marks) {
            context.lineWidth = 2 / zoom
            context.strokeStyle = MARK
            const room = 6 / zoom
            context.beginPath()
            context.ellipse(
              left + broad / 2,
              top + tall / 2,
              Math.max(broad / 2 + room, 12 / zoom),
              Math.max(tall / 2 + room, 12 / zoom),
              0,
              0,
              Math.PI * 2
            )
            context.stroke()
          }
          if (cross !== undefined) {
            context.setTransform(ratio, 0, 0, ratio, 0, 0)
            context.lineCap = "butt"
            const [crossX, crossY] = cross
            for (const [broad, color] of [
              [5, "#fff"],
              [2, MARK]
            ] as const) {
              context.lineWidth = broad
              context.strokeStyle = color
              context.beginPath()
              for (const [byX, byY] of Record.values(ARROWS)) {
                context.moveTo(crossX + byX * 6, crossY + byY * 6)
                context.lineTo(crossX + byX * 20, crossY + byY * 20)
              }
              context.stroke()
            }
          }
          if (drawing.length > 1) {
            context.setTransform(ratio, 0, 0, ratio, 0, 0)
            context.lineCap = "round"
            context.lineJoin = "round"
            context.lineWidth = BRUSH * 2
            context.strokeStyle = taking ? "rgb(255 255 255 / 0.45)" : "rgb(0 0 0 / 0.5)"
            context.beginPath()
            Array.forEach(drawing, ([px, py], i) => (i === 0 ? context.moveTo(px, py) : context.lineTo(px, py)))
            context.stroke()
          }
        }
        const again = () => {
          if (asked === 0) {
            asked = requestAnimationFrame(() => draw())
          }
        }
        const sizes = new ResizeObserver(() => again())

        const inPhoto = ([px, py]: Point): Point => {
          const { height, width } = size()
          const { x, y, zoom } = looking()
          return [x + (px - width / 2) / zoom, y + (py - height / 2) / zoom]
        }
        const send = (event: StageEvent) => Queue.offerUnsafe(queue, event)
        const move = (look: Look) => {
          const { x, y, zoom } = looking()
          if (look.x !== x || look.y !== y || look.zoom !== zoom) {
            sent = look
            send(StageEvent.Moved({ look: look.zoom === frame().first.zoom ? null : look }))
          }
        }
        // A line around something at the photo's edge may go past it. What lies wholly beside the photo marks nothing.
        const mark = (kind: Gesture["kind"], at: ReadonlyArray<Point>, take: boolean, radius: number) => {
          const photo = studio.look("photo")
          const all = Array.map(at, (point) => inPhoto(point))
          if (photo === undefined) {
            return
          }
          const [right, bottom] = [photo.width - 1, photo.height - 1]
          const isInside = ([x, y]: Point) => x >= 0 && y >= 0 && x <= right && y <= bottom
          // Nobody draws a line right on the photo's edge, so one that comes close to it is meant to be there.
          const near = 0.8 * radius
          const onto = (value: number, end: number) => (value < near ? 0 : value > end - near ? end : value)
          if (Array.some(all, (point) => isInside(point))) {
            const points =
              kind === "loop"
                ? Array.map(all, ([x, y]): Point => [onto(x, right), onto(y, bottom)])
                : Array.filter(all, (point) => isInside(point))
            send(StageEvent.Marked({ kind, take, points, radius }))
          }
        }

        // Where the arrow keys have moved the cross that Enter marks with.
        let cross: Point | undefined
        const press = (event: KeyboardEvent) => {
          const { height, width } = size()
          const step = event.shiftKey ? 48 : 12
          const by = Option.getOrUndefined(Record.get(ARROWS, event.key))
          if (!scene.points || event.ctrlKey || event.metaKey || (by === undefined && event.key !== "Enter")) {
            return
          }
          event.preventDefault()
          if (by !== undefined) {
            const [x, y] = cross ?? [width / 2, height / 2]
            cross = [
              Math.min(width - 1, Math.max(0, x + by[0] * step)),
              Math.min(height - 1, Math.max(0, y + by[1] * step))
            ]
          } else if (cross !== undefined) {
            const { zoom } = looking()
            mark("tap", [cross], scene.takes && !event.altKey, BRUSH / zoom)
          }
          again()
        }

        const hold = (is: boolean) => {
          held = is
          canvas.parentElement?.toggleAttribute("data-held", is && scene.patch !== null)
          again()
        }

        let from: { readonly at: Point; readonly look: Look; moved: boolean; readonly pans: boolean } | undefined
        let holding: ReturnType<typeof setTimeout> | undefined

        // The fingers of a gesture that began here, in the order they came. The first two zoom and move the picture.
        const fingers = new Map<number, Point>()
        let pinch: { readonly look: Look; readonly between: Point; readonly apart: number } | undefined

        const pointOf = (event: PointerEvent | WheelEvent): Point => {
          const { left, top } = canvas.getBoundingClientRect()
          return [event.clientX - left, event.clientY - top]
        }
        const down = (event: PointerEvent) => {
          canvas.setPointerCapture(event.pointerId)
          if (event.pointerType === "touch") {
            fingers.set(event.pointerId, pointOf(event))
          }
          const pans = !scene.points || event.button === 1 || event.button === 2
          from = { at: pointOf(event), look: looking(), moved: false, pans }
          if (pans) {
            // oxlint-disable-next-line effecttsgo/global-timers -- a press that lasts, measured where it is heard
            holding = setTimeout(() => hold(true), HOLD)
          } else {
            taking = scene.takes && !event.altKey
            drawing = [from.at]
          }
        }
        const grip = () => {
          const [one, other] = [...fingers.values()]
          pinch = one === undefined || other === undefined ? undefined : { look: looking(), ...spanOf(one, other) }
        }
        // Another finger, wherever it lands: the pictures are small on a phone, and two fingers are often on two of them.
        // What the first one began is dropped, and nothing begins again until all of them are lifted.
        const join = (event: PointerEvent) => {
          if (event.pointerType !== "touch" || fingers.size === 0) {
            return
          }
          if (event.isPrimary) {
            fingers.clear()
            pinch = undefined
            return
          }
          event.stopPropagation()
          canvas.setPointerCapture(event.pointerId)
          fingers.set(event.pointerId, pointOf(event))
          clearTimeout(holding)
          from = undefined
          drawing = []
          hold(false)
          grip()
        }
        const drag = (event: PointerEvent) => {
          const at = pointOf(event)
          if (fingers.has(event.pointerId)) {
            fingers.set(event.pointerId, at)
          }
          const [one, other] = [...fingers.values()]
          if (pinch !== undefined && one !== undefined && other !== undefined) {
            const { apart, between } = spanOf(one, other)
            move(carry(frame(), pinch.look, pinch.between, between, apart / pinch.apart))
          } else if (from !== undefined && !from.pans) {
            drawing.push(at)
            again()
          } else if (from !== undefined && (from.moved || Math.hypot(at[0] - from.at[0], at[1] - from.at[1]) > TAP)) {
            from.moved = true
            clearTimeout(holding)
            move(carry(frame(), from.look, from.at, at))
          }
        }
        const up = (event: PointerEvent, isCancelled: boolean) => {
          fingers.delete(event.pointerId)
          if (pinch !== undefined) {
            grip()
          }
          clearTimeout(holding)
          if (from === undefined) {
            return
          }
          if (isCancelled) {
            // The finger scrolls the page.
            drawing = []
          } else if (!from.pans) {
            const { zoom } = looking()
            const kind = kindOf(drawing)
            // A finger moves a little as it taps.
            mark(kind, kind === "tap" ? drawing.slice(0, 1) : drawing, taking, BRUSH / zoom)
            drawing = []
          } else if (!from.moved && !held) {
            send(StageEvent.Pressed())
          }
          from = undefined
          hold(false)
        }
        const wheel = (event: WheelEvent) => {
          event.preventDefault()
          // A mouse wheel goes in whole steps one way. Two fingers on a trackpad go any way, and pinch with ctrl.
          const steps = event.deltaMode !== 0 || (event.deltaX === 0 && Math.abs(event.deltaY) >= 100)
          if (!event.ctrlKey && !steps) {
            move(carry(frame(), looking(), [event.deltaX, event.deltaY], [0, 0]))
            return
          }
          const at = pointOf(event)
          move(carry(frame(), looking(), at, at, Math.exp(-event.deltaY * (steps ? 0.0016 : 0.012))))
        }
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const ends = new AbortController()
            sizes.observe(canvas)
            window.addEventListener("pointerdown", (event) => join(event), { capture: true, signal: ends.signal })
            canvas.addEventListener("pointerdown", (event) => down(event))
            canvas.addEventListener("pointermove", (event) => drag(event))
            canvas.addEventListener("pointerup", (event) => up(event, false))
            canvas.addEventListener("pointercancel", (event) => up(event, true))
            canvas.addEventListener("touchstart", (event) => keepsStill(event), { passive: false })
            canvas.addEventListener("touchmove", (event) => keepsStill(event), { passive: false })
            canvas.addEventListener("wheel", (event) => wheel(event), { passive: false })
            canvas.addEventListener("contextmenu", (event) => event.preventDefault())
            canvas.addEventListener("keydown", (event) => press(event))
            canvas.addEventListener("blur", () => {
              cross = undefined
              again()
            })
            return { ends, stop: studio.watch(() => again()) }
          }),
          ({ ends, stop }) =>
            Effect.sync(() => {
              sizes.disconnect()
              ends.abort()
              stop()
              cancelAnimationFrame(asked)
              clearTimeout(holding)
            })
        )
        yield* Effect.forkScoped(
          Stream.runForEach(changes, (next) =>
            Effect.sync(() => {
              if (next.scene.lines !== scene.lines) {
                path = pathOf(next.scene.lines)
              }
              scene = next.scene
              sent = undefined
              again()
            })
          )
        )
        again()
      })
    )
)

/**
 * Divides an element's room among `cells` pictures of one shape, so that they
 * are as large as they can be, and gives what is left over to the last child: in
 * the empty places of the last row, or else in a strip below.
 *
 * It sets `--columns`, `--rows`, `--rest` and `--aspect` on the element, and the
 * class `strip` when nothing is left over.
 *
 * @since 0.0.0
 * @category mounts
 */
export const Divide = Mount.make(
  "Divide",
  { args: { cells: Schema.Finite, aspect: Schema.Finite } },
  (element: HTMLElement, first, changes) =>
    Effect.gen(function* () {
      let wanted = first
      const divide = () => {
        const { clientHeight: high, clientWidth: wide } = element
        const { aspect, cells } = wanted
        let best = { columns: 1, rows: cells, rest: 0, size: 0 }
        for (let columns = 1; columns <= cells; columns++) {
          const rows = Math.ceil(cells / columns)
          const rest = columns * rows - cells
          const size = Math.min(wide / columns / aspect, (high - (rest === 0 ? STRIP : 0)) / rows - BAR)
          if (size > best.size) {
            best = { columns, rows, rest, size }
          }
        }
        element.style.setProperty("--columns", `${best.columns}`)
        element.style.setProperty("--rows", `${best.rows}`)
        element.style.setProperty("--rest", `${Math.max(best.rest, 1)}`)
        element.style.setProperty("--aspect", `${aspect}`)
        element.classList.toggle("strip", best.rest === 0)
      }
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const sizes = new ResizeObserver(() => divide())
          sizes.observe(element)
          return sizes
        }),
        (sizes) => Effect.sync(() => sizes.disconnect())
      )
      yield* Effect.forkScoped(
        Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            wanted = next
            divide()
          })
        )
      )
      divide()
      return Component.noop
    })
)
