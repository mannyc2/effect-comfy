/**
 * What each thing that can be drawn looks like, mark by mark: sheets of
 * ComfyUI's own nodes in both looks.
 *
 * `sheets/<name>.json` are workflows that the editor of ComfyUI 0.48.0 saved,
 * and the drawings of them were compared with pictures of it. The reports,
 * `__snapshots__/sheet-<name>-<look>.txt`, have a line for each mark, in the
 * order they are painted, under the part of the workflow that it draws. When a
 * report changes, look at the drawing (`comfy draw sheets/<name>.json`) and, if
 * that is right, write a new report with `vitest -u`.
 */
import { NodeServices } from "@effect/platform-node"
import * as Scene from "@effect-diagram/scene/Scene"
import type * as Text from "@effect-diagram/text/Text"
import { layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Layer, Match, Option, Path, Predicate, Record, Schema, String } from "effect"
import { Fonts, Frame, Look, WorkflowImage, WorkflowView } from "../../src/draw/index.ts"
import { EditorWorkflow, NodeSpec } from "../../src/workflow/index.ts"
import * as Recording from "./Recording.ts"

const looks = { classic: Look.classic, nodes2: Look.nodes2 }

type Specs = Readonly<Record<string, NodeSpec.NodeSpec>>
type View = (
  editor: EditorWorkflow.EditorWorkflow,
  specs: Specs
) => Effect.Effect<WorkflowView.WorkflowView, WorkflowView.UnknownName | WorkflowView.AmbiguousName>

const bottle: WorkflowView.Picture = { mime: "image/png", data: "", width: 640, height: 480 }

// Each sheet with the file it is made from.
const sheets: Readonly<Record<string, readonly [file: string, view: View]>> = {
  widgets: ["widgets", (editor, specs) => WorkflowView.make(editor, specs)],
  primitives: ["primitives", (editor, specs) => WorkflowView.make(editor, specs)],
  nodes: ["nodes", (editor, specs) => WorkflowView.make(editor, specs)],
  sockets: ["sockets", (editor, specs) => WorkflowView.make(editor, specs)],
  notes: ["notes", (editor, specs) => WorkflowView.make(editor, specs)],
  inside: ["nodes", (editor, specs) => WorkflowView.makeInside(editor, specs, "41")],
  // What a view can say that no file does.
  told: [
    "nodes",
    Effect.fnUntraced(function* (editor, specs) {
      const part = yield* WorkflowView.makePart(editor, specs, ["1", "7", "8", "10", "20", "22", "23", "31", "41"])
      const failed = Array.reduce(["1", "7", "8", "10", "31", "41"], part, (view, id) =>
        WorkflowView.withFailure(view, id)
      )
      const lit = yield* WorkflowView.withHighlight(failed, ["1", "7", "8", "10", "20", "22", "31", "41"])
      return WorkflowView.withPictures(WorkflowView.withIds(lit), { "20": bottle, "22": bottle })
    })
  ]
}

const rounded = (value: number): string => `${Math.round(value * 10) / 10 + 0}`

const boxText = ({ height, width, x, y }: WorkflowView.Box): string =>
  `${rounded(x)},${rounded(y)} ${rounded(width)}x${rounded(height)}`

// Where an outline is, and enough of its course to tell it from another one there.
const outlineText = (mark: Extract<Scene.Mark, { readonly _tag: "Path" }>): string => {
  const { contours } = mark.outline
  const points = Array.flatMap(contours, (contour) => contour.points)
  const course = Array.reduce(points, 0, (sum, value, index) => sum + value * ((index % 7) + 1))
  return `${boxText(Scene.bounds([mark]))} ${contours.length}/${points.length / 2} ~${rounded(course / points.length)}`
}

const fontText = ({ family, size, style, weight }: Text.Font): string => {
  const [face] = String.split(family, ",")
  return `${face} ${weight} ${rounded(size)}${style === "italic" ? " italic" : ""}`
}

const shapeOf = (mark: Scene.Mark): string =>
  Match.valueTags(mark, {
    Rect: ({ radius = 0, ...box }) => `box ${boxText(box)}${radius === 0 ? "" : ` r${rounded(radius)}`}`,
    Ellipse: ({ cx, cy, rx }) => `circle ${rounded(cx)},${rounded(cy)} r${rounded(rx)}`,
    Path: (path) => `path ${outlineText(path)}`,
    Text: ({ anchor, font, lines, x, y }) => {
      const height = lines.length > 1 ? ` / ${rounded((font.lineHeight ?? 1) * font.size)}` : ""
      return `text ${rounded(x)},${rounded(y)} ${anchor} "${Array.join(lines, "|")}" ${fontText(font)}${height}`
    },
    Icon: () => "icon",
    Image: (picture) => `picture ${boxText(picture)}`
  })

const namesOf = (names: string | ReadonlyArray<string> | undefined): ReadonlyArray<string> => Array.ensure(names ?? [])

const strengthOf = (opacity = 1): ReadonlyArray<string> => (opacity === 1 ? [] : [`${rounded(opacity * 100)}%`])

const paintText = ({ dash, effect, fill, opacity, stroke, strokeWidth }: Scene.Paint = {}): string =>
  Array.join(
    [
      ...namesOf(fill),
      ...(stroke === undefined ? [] : [`line ${rounded(strokeWidth ?? 1)} ${stroke}`]),
      ...(dash === undefined
        ? []
        : [
            `dash ${Array.join(
              Array.map(dash, (each) => rounded(each)),
              " "
            )}`
          ]),
      ...strengthOf(opacity),
      ...namesOf(effect)
    ],
    " "
  )

// What a group does to all that is in it, if anything.
const groupText = ({ clip, effect, opacity }: Scene.Group): ReadonlyArray<string> => [
  ...(clip !== undefined && Predicate.isTagged(clip, "Rect") ? [`cut to ${boxText(clip)}`] : []),
  ...strengthOf(opacity),
  ...namesOf(effect)
]

const reportOf = ({ groups = [], marks }: Scene.Scene): string => {
  const groupsById = new Map(Array.map(groups, (group) => [group.id, group] as const))
  // From the outermost.
  const around = (id: string | undefined): ReadonlyArray<string> =>
    Option.match(
      Option.flatMapNullishOr(Option.fromUndefinedOr(id), (each) => groupsById.get(each)),
      {
        onNone: () => [],
        onSome: (group) => [...around(group.parent), ...groupText(group)]
      }
    )
  const [, lines] = Array.mapAccum(marks, { part: "", group: "" }, (last, mark) => {
    const part = mark.part ?? ""
    const group = Array.join(around(mark.group), ", ")
    const paint = paintText(mark.paint)
    return [
      { part, group },
      [
        ...(part === last.part ? [] : [part]),
        ...(group === last.group && part === last.part
          ? []
          : group === "" && part !== last.part
            ? []
            : [` [${group}]`]),
        ` ${shapeOf(mark)}${paint === "" ? "" : ` ${paint}`}`
      ]
    ] as const
  })
  return `${Array.join(Array.flatten(lines), "\n")}\n`
}

const decodeSheet = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

const readSheet = Effect.fnUntraced(function* (name: string) {
  const [fs, path] = [yield* FileSystem.FileSystem, yield* Path.Path]
  const file = yield* path.fromFileUrl(new URL(`./sheets/${name}.json`, import.meta.url))
  return yield* EditorWorkflow.decode(yield* decodeSheet(yield* fs.readFileString(file)))
})

layer(Fonts.layer.pipe(Layer.merge(Recording.layer("0.48.0")), Layer.provideMerge(NodeServices.layer)))(
  "a sheet",
  (it) => {
    for (const [name, [file, viewOf]] of Record.toEntries(sheets)) {
      for (const [called, look] of Record.toEntries(looks)) {
        it.effect(`of ${name} looks as it did in the ${called} look`, ({ expect }) =>
          Effect.gen(function* () {
            const { objectInfo } = yield* Recording.Recording
            const info = yield* Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(yield* objectInfo)
            const view = yield* viewOf(yield* readSheet(file), NodeSpec.fromObjectInfo(info))
            const scene = yield* WorkflowImage.scene(view, { look, frame: Frame.none })
            yield* Effect.promise(() =>
              expect(reportOf(scene)).toMatchFileSnapshot(`./__snapshots__/sheet-${name}-${called}.txt`)
            )
          })
        )
      }
    }
  }
)
