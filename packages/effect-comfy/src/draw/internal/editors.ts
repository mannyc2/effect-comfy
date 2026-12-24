/**
 * The widgets that only Nodes 2.0 has an editor for, such as a curve: what
 * ComfyUI calls each, how high its row is and what it shows while there is
 * nothing in it. What a file keeps for one, the points of a curve say, is not
 * drawn. One with much more to it than words has a picture and its name in its
 * place.
 */
import * as Geometry from "@effect-diagram/scene/Geometry"
import { Option, Record } from "effect"
import type { Theme } from "../Theme.ts"
import type { Box } from "../WorkflowView.ts"
import * as Icons from "./icons.ts"
import type { Measure } from "./look.ts"
import { drop, ellipsized, type Pen, type Type, wrapped } from "./pen.ts"
import type { Height } from "./rows.ts"

export interface Editor {
  /** What the classic look says is for Nodes 2.0 only, nothing where it says nothing. */
  readonly name: string
  /** The height of its row so wide. */
  readonly height: (width: number, measure: Measure) => Height
  readonly draw: (pen: Pen, theme: Theme, row: Box) => void
}

const linesOf = (says: string, size: number, room: number, measure: Measure): ReadonlyArray<string> =>
  wrapped(says, room, (text) => measure(text, { size }), Infinity)

// Words in the middle of a box, on as many lines as they need.
const drawWords = (pen: Pen, box: Box, says: string, type: Type, line: number): void => {
  const lines = linesOf(says, type.size, box.width, (text, each) => pen.width(text, each))
  const top = box.y + (box.height - lines.length * line) / 2
  for (const [index, text] of lines.entries()) {
    pen.text({ x: box.x + box.width / 2, y: top + (index + 0.5) * line + drop(type.size) }, text, type, "middle")
  }
}

/** The buttons that take back a change and make it again, which there is none of yet. */
export const drawHistory = (pen: Pen, { nodes2 }: Theme, right: number, middle: number): void => {
  Icons.draw(pen, Icons.undo, { x: right - 56, y: middle - 8 }, { color: nodes2.value, opacity: 0.5 })
  Icons.draw(pen, Icons.redo, { x: right - 24, y: middle - 8 }, { color: nodes2.value, opacity: 0.5 })
}

const drawName =
  (name: string): Editor["draw"] =>
  (pen, { nodes2 }, row) => {
    const type: Type = { size: 12, color: nodes2.text }
    const [center, middle] = [row.x + row.width / 2, row.y + row.height / 2]
    const shown = ellipsized(name, row.width, (text) => pen.width(text, type))
    Icons.draw(pen, Icons.picture, { x: center - 16, y: middle - 34 }, { color: nodes2.icon, size: 32 })
    pen.text({ x: center, y: middle + 20 }, shown, type, "middle")
  }

// The numbers of the box have rows of their own below.
const drawCrop: Editor["draw"] = (pen, theme, row) => {
  const { nodes2 } = theme
  const center = row.x + row.width / 2
  Icons.draw(pen, Icons.picture, { x: center - 24, y: row.y + 1 }, { color: nodes2.text, size: 48 })
  const says: Type = { size: 14, color: nodes2.text }
  pen.text({ x: center, y: row.y + 66 + drop(14) }, "No input image connected", says, "middle")
  const middle = row.y + 96
  pen.text({ x: row.x, y: middle + drop(12) }, "Ratio", { size: 12, color: nodes2.text })
  pen.text({ x: row.x + 55, y: middle + drop(12) }, "Custom", { size: 12, color: nodes2.value })
  Icons.draw(pen, Icons.chevronDown, { x: row.x + 99, y: middle - 8 }, { color: nodes2.icon })
  Icons.draw(pen, Icons.lockOpen, { x: row.x + 148, y: middle - 7 }, { color: nodes2.value, size: 14 })
  drawHistory(pen, theme, row.x + row.width, middle)
}

const noComposite = "Run the workflow to generate a composite"

const drawCompositor: Editor["draw"] = (pen, { nodes2 }, row) => {
  drawWords(pen, { ...row, height: row.height - 36 }, noComposite, { size: 12, color: nodes2.icon }, 16)
  const text = "Open Compositor"
  const type: Type = { size: 12, weight: 500, color: nodes2.value }
  const start = row.x + (row.width - pen.width(text, type) - 24) / 2
  const middle = row.y + row.height - 16
  // It has nothing to open.
  pen.group({ opacity: 0.5 }, () => {
    Icons.draw(pen, Icons.layers, { x: start, y: middle - 8 }, { color: nodes2.value })
    pen.text({ x: start + 24, y: middle + drop(12) }, text, type)
  })
}

const noVideo = "Select or connect a video to preview and edit"

// How high the box is that asks for a video, and what is in it.
const videoOf = (width: number, measure: Measure) => {
  const inside = 28 + 20 * linesOf(noVideo, 14, width - 34, measure).length
  return { inside, height: Math.max(96, inside + 34) }
}

const drawVideo: Editor["draw"] = (pen, { nodes2 }, row) => {
  const { height, inside } = videoOf(row.width, (text, type) => pen.width(text, type))
  const top = row.y + (height - inside) / 2
  const line = { fill: "none", stroke: nodes2.edge, strokeWidth: 1, dash: [3, 2] }
  pen.box(Geometry.inflate({ ...row, height }, -0.5), 7.5, line)
  Icons.draw(pen, Icons.film, { x: row.x + row.width / 2 - 12, y: top }, { color: nodes2.icon, size: 24 })
  const says = { x: row.x + 17, y: top + 28, width: row.width - 34, height: inside - 28 }
  drawWords(pen, says, noVideo, { size: 14, color: nodes2.icon }, 20)
}

const editors: Readonly<Record<string, Editor>> = {
  BOUNDING_BOX: {
    name: "BoundingBox",
    height: () => 32,
    draw: (pen, theme, { width, x, y }) => drawHistory(pen, theme, x + width, y + 16)
  },
  BOUNDING_BOXES: {
    name: "Bounding Boxes",
    height: (width) => ({ least: width + 36 }),
    draw: drawName("Bounding Boxes")
  },
  COMPOSITOR: {
    name: "Compositor",
    height: (width, measure) => ({ least: 36 + 16 * linesOf(noComposite, 12, width, measure).length }),
    draw: drawCompositor
  },
  CURVE: { name: "Curve", height: (width) => ({ least: width + 36 }), draw: drawName("Curve") },
  IMAGECOMPARE: {
    name: "Image compare",
    height: () => ({ least: 128 }),
    draw: (pen, { nodes2 }, row) => drawWords(pen, row, "No images to compare", { size: 12, color: nodes2.text }, 16)
  },
  // What the editor makes of a box to crop an image to.
  IMAGECROP: { name: "ImageCrop", height: () => 112, draw: drawCrop },
  // Its tools are beside each other once there is room for that.
  PAINTER: {
    name: "Painter",
    height: (width) => ({ least: width + (width < 350 ? 456 : 288) }),
    draw: drawName("Painter")
  },
  RANGE: { name: "Range", height: () => ({ least: 76 }), draw: drawName("Range") },
  VIDEO_EDIT: {
    name: "",
    height: (width, measure) => ({ least: videoOf(width, measure).height }),
    draw: drawVideo
  }
}

/** The editor of a widget of this type, for one that is not known by the widget's label. */
export const editorOf = (type: string, label: string): Editor =>
  Option.getOrElse(Record.get(editors, type), () => ({
    name: label,
    height: () => ({ least: 128 }),
    draw: drawName(label)
  }))
