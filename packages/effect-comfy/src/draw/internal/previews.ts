/**
 * What the editor shows a result in, the same in both looks: a picture, and the
 * stage of a 3D model.
 */
import * as Scene from "@effect-diagram/scene/Scene"
import { Array, type Data, Option, Result } from "effect"
import type { Theme } from "../Theme.ts"
import type { Box, Picture, Point, WidgetKind } from "../WorkflowView.ts"
import * as Icons from "./icons.ts"
import type { Pen, Type } from "./pen.ts"

// Where something of this size is, as large as fits in the middle of a box.
const fitted = (size: Pick<Box, "width" | "height">, box: Box): Box => {
  const scale = Math.min(box.width / size.width, box.height / size.height)
  const width = size.width * scale
  const height = size.height * scale
  return { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height }
}

/** A picture as large as fits in the middle of a box. Gives where it is. */
export const drawPicture = (pen: Pen, picture: Picture, box: Box): Box => {
  const shown = fitted(picture, box)
  pen.picture(shown, picture)
  return shown
}

/** What the editor writes under a picture. */
export const sizeText = ({ height, width }: Picture): string => `${width} \u{d7} ${height}`

// The stage is a floor 20 by 20 seen from (10, 10, 10), which looks at its
// middle with a view 35 degrees high.
const reach = 10
const lens = 1 / Math.tan((35 / 2) * (Math.PI / 180))

const project = (x: number, z: number): Point => {
  const depth = (3 * reach - x - z) / Math.sqrt(3)
  return { x: ((x - z) / Math.sqrt(2) / depth) * lens, y: ((x + z) / Math.sqrt(6) / depth) * lens }
}

interface FloorLine {
  readonly from: Point
  readonly to: Point
  readonly isMiddle: boolean
}

const floor: ReadonlyArray<FloorLine> = Array.flatMap(Array.range(-reach, reach), (at) => [
  { from: project(at, -reach), to: project(at, reach), isMiddle: at === 0 },
  { from: project(-reach, at), to: project(reach, at), isMiddle: at === 0 }
])

const axes: ReadonlyArray<readonly [x: number, y: number, color: string]> = [
  [0, -26, "#88ff44"],
  [-22.5, 13, "#4488ff"],
  [22.5, 13, "#ff4466"]
]

const barHeight = 40

// However small its node is, the editor makes a stage this high, and cuts it off.
const leastView = 200

const drawFloor = (pen: Pen, view: Box): void => {
  const half = view.height / 2
  const middle = { x: view.x + view.width / 2, y: view.y + half }
  const on = (at: Point): Point => ({ x: middle.x + at.x * half, y: middle.y + at.y * half })
  const [middles, others] = Array.partition(floor, (line) => (line.isMiddle ? Result.succeed(line) : Result.fail(line)))
  for (const [lines, color] of [
    [others, "#888888"],
    [middles, "#444444"]
  ] as const) {
    pen.outline(
      Scene.cubicOutline(
        Array.map(lines, ({ from, to }) => {
          const [a, b] = [on(from), on(to)]
          return { points: [a.x, a.y, a.x, a.y, b.x, b.y, b.x, b.y], closed: false }
        })
      ),
      { stroke: color, strokeWidth: 0.9 }
    )
  }
}

const drawAxes = (pen: Pen, at: Point): void => {
  // The ends that point away.
  for (const [dx, dy] of axes) {
    pen.circle({ x: at.x - dx, y: at.y - dy }, 7, { fill: "#000000", opacity: 0.2 })
  }
  for (const [dx, dy, color] of axes) {
    const end = { x: at.x + dx, y: at.y + dy }
    pen.line([at, end], { stroke: color, strokeWidth: 2 })
    pen.circle(end, 7, { fill: color })
  }
}

const background = "#282828"

// What is left of a box on both sides of one that is as wide or as high as it is.
const around = (inner: Box, box: Box): ReadonlyArray<Box> => {
  const [wide, high] = [inner.x - box.x, inner.y - box.y]
  return wide > high
    ? [
        { ...box, width: wide },
        { ...box, x: inner.x + inner.width, width: wide }
      ]
    : high > 0
      ? [
          { ...box, height: high },
          { ...box, y: inner.y + inner.height, height: high }
        ]
      : []
}

// The words come once there is room for them.
const drawTools = (pen: Pen, { nodes2 }: Theme, { height, width, x, y }: Box, { backdrop, records }: Stage): void => {
  const color = nodes2.value
  const type: Type = { size: 14, color, weight: 500 }
  const isWide = width >= 500
  const top = y + 12
  const bottom = y + height - barHeight
  const say = (text: string, at: number, bar = y): number => {
    pen.text({ x: at, y: bar + 25 }, text, type)
    return at + pen.width(text, type)
  }
  if (!isWide) {
    Icons.draw(pen, Icons.layers, { x: x + 18, y: top }, { color })
  }
  const menu = (isWide ? say("Scene", x + 18) : x + 34) + 6
  Icons.draw(pen, Icons.chevronDown, { x: menu, y: top }, { color })
  pen.box({ x: menu + 34, y: y + 10, width: 1, height: 20 }, 0, { fill: nodes2.rule })
  let button = menu + 43
  for (const [icon, text] of [
    [Icons.grid, "Show grid"],
    [Icons.palette, "BG Color"],
    ...(backdrop ? [[Icons.picture, "BG Image"] as const] : [])
  ] as const) {
    const end = isWide ? button + 30 + pen.width(text, type) : button + 24
    if (icon === Icons.grid) {
      const high = isWide ? 28 : 24
      const pill = { x: button, y: y + 20 - high / 2, width: end + 8 - button, height: high }
      pen.box(pill, 6, { fill: nodes2.raised })
    }
    Icons.draw(pen, icon, { x: button + 8, y: top }, { color })
    if (isWide) {
      say(text, button + 30)
    }
    button = end + 12
  }
  if (records) {
    Icons.draw(pen, Icons.camera, { x: x + 18, y: bottom + 12 }, { color })
    if (isWide) {
      say("Record", x + 40, bottom)
    }
  }
  for (const [icon, size, fromRight] of [
    [Icons.download, 16, 24],
    [Icons.corners, 16, 60],
    [Icons.expand, 18, 96]
  ] as const) {
    const at = { x: x + width - fromRight - size / 2, y: bottom + (barHeight - size) / 2 }
    Icons.draw(pen, icon, at, { color, size })
  }
}

type Stage = Data.TaggedEnum.Value<WidgetKind, "Model">

/** The stage of a 3D model with nothing on it, between its two toolbars. */
export const drawStage = (pen: Pen, theme: Theme, room: Box, stage: Stage): void => {
  const box = { ...room, height: Math.max(room.height, 2 * barHeight) }
  const { height, width, x, y } = box
  const seen = { x, y: y + barHeight, width, height: height - 2 * barHeight }
  const view = { ...seen, height: Math.max(seen.height, leastView) }
  pen.box(box, 0, { fill: theme.nodes2.panel })
  pen.group({ clip: seen }, () => {
    // What is outside the picture is darker, and the floor as large as fits it.
    const picture = Option.match(stage.frame, {
      onNone: () => view,
      onSome: ({ x: wide, y: high }) => fitted({ width: wide, height: high }, view)
    })
    pen.box(view, 0, { fill: background })
    drawFloor(pen, picture)
    for (const side of around(picture, view)) {
      pen.box(side, 0, { fill: "#000000", opacity: 0.5 })
    }
    drawAxes(pen, { x: x + 64, y: view.y + view.height - 64 })
  })
  drawTools(pen, theme, box, stage)
}

/** Where the editor shows what a webcam sees, with no camera on. */
export const drawWebcam = (pen: Pen, box: Box): void => pen.box(box, 0, { fill: "rgba(0,0,0,0.25)" })

/** What the camera of a scene sees, below the bar that moves it. */
export const drawCamera = (pen: Pen, { nodes2 }: Theme, { height, width, x, y }: Box): void => {
  pen.box({ x, y, width, height: Math.min(height, barHeight) }, 0, { fill: nodes2.panel })
  const view = { x, y: y + barHeight, width, height: Math.max(0, height - barHeight) }
  pen.group({ clip: view }, () => {
    pen.box(view, 0, { fill: background })
    drawFloor(pen, view)
  })
}
