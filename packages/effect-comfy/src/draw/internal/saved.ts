/**
 * What the file of a workflow keeps for the editor, and no run of it needs:
 * where its nodes are and what color, its groups, and how its links run.
 */
import * as Color from "@effect-diagram/scene/Color"
import { Array, Option, Record, Schema, String } from "effect"
import { itemsOf } from "../../internal/itemsOf.ts"
import type * as EditorWorkflow from "../../workflow/EditorWorkflow.ts"
import type { Box, End, Group, Link, Node, Point, Reroute } from "../WorkflowView.ts"

type Fields = Readonly<Record<string, unknown>>

export const decodeText = Schema.decodeUnknownOption(Schema.NonEmptyString)
export const decodeNumber = Schema.decodeUnknownOption(Schema.Finite)
export const decodeRecord = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))

export const textField = (record: Fields, name: string): Option.Option<string> =>
  Option.flatMap(Record.get(record, name), (value) => decodeText(value))

/** One that nothing can read is none, as on the editor's canvas. */
export const colorField = (record: Fields, name: string): Option.Option<string> =>
  Option.filter(textField(record, name), (color) => Option.isSome(Color.rgba(color)))

export const hasFlag = (record: Fields, name: string): boolean =>
  Option.exists(
    Option.flatMap(Record.get(record, "flags"), (flags) => decodeRecord(flags)),
    (flags) => Option.contains(Record.get(flags, name), true)
  )

const shapes = new Map<unknown, Node["shape"]>([
  [1, "Box"],
  ["box", "Box"],
  [4, "Card"],
  ["card", "Card"]
])

/** The shape of a node that was given one, by LiteGraph's number or name for it. */
export const shapeOf = (saved: unknown): Option.Option<Node["shape"]> => Option.fromUndefinedOr(shapes.get(saved))

/** What a widget's input says the widget is called. */
export const decodeWidgetName = Schema.decodeUnknownOption(Schema.Struct({ name: Schema.NonEmptyString }))

// -----------------------------------------------------------------------------
// Places
// -----------------------------------------------------------------------------

// Some numbers. Older editors saved a typed array, which JSON writes as an
// object with the keys "0" and "1".
const Pair = Schema.Union([
  Schema.TupleWithRest(Schema.Tuple([Schema.Finite, Schema.Finite]), [Schema.Unknown]),
  Schema.Struct({ 0: Schema.Finite, 1: Schema.Finite })
])
const Bounding = Schema.Union([
  Schema.TupleWithRest(Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite, Schema.Finite]), [Schema.Unknown]),
  Schema.Struct({ 0: Schema.Finite, 1: Schema.Finite, 2: Schema.Finite, 3: Schema.Finite })
])
const decodePair = Schema.decodeUnknownOption(Pair)
const decodeBounding = Schema.decodeUnknownOption(Bounding)

const decodeRenderer = Schema.decodeUnknownOption(Schema.Struct({ workflowRendererVersion: Schema.String }))

/**
 * What the places and sizes in a file are multiplied by. Editors before 1.42
 * saved a workflow last shown in Nodes 2.0 with every one of them 1.2 times
 * larger, which later ones undo as they load it (`ensureCorrectLayoutScale.ts`).
 */
export const scaleOf = ({ extra }: Pick<EditorWorkflow.EditorWorkflow, "extra">): number =>
  Option.exists(decodeRenderer(extra), ({ workflowRendererVersion }) => workflowRendererVersion === "Vue") ? 1 / 1.2 : 1

export const pointOf = (value: unknown, scale: number): Option.Option<Point> =>
  Option.map(decodePair(value), (pair) => ({ x: pair[0] * scale, y: pair[1] * scale }))

export const boxOf = (value: unknown, scale: number): Option.Option<Box> =>
  Option.map(decodeBounding(value), (bounding) => ({
    x: bounding[0] * scale,
    y: bounding[1] * scale,
    width: bounding[2] * scale,
    height: bounding[3] * scale
  }))

const decodeTitle = Schema.decodeUnknownOption(Schema.String)

/** The groups that a file has. */
export const groupsOf = (editor: EditorWorkflow.EditorWorkflow, scale: number): ReadonlyArray<Group> =>
  itemsOf(editor["groups"], (item, index) =>
    Option.flatMap(decodeRecord(item), (group) =>
      Option.map(boxOf(group["bounding"], scale), (box) => ({
        index,
        title: Option.getOrElse(decodeTitle(group["title"]), () => "Group"),
        box,
        color: colorField(group, "color"),
        pinned: hasFlag(group, "pinned"),
        faded: false
      }))
    )
  )

// -----------------------------------------------------------------------------
// Links
// -----------------------------------------------------------------------------

/** The type of a socket or a link: `*`, any, for one that does not say. */
export const typeText = (type: unknown): string => Option.getOrElse(decodeText(type), () => "*")

/** A link, in whichever of the two ways a file has it. `last` is the dot that it comes from to its end. */
export interface SavedLink {
  readonly id: number
  readonly type: string
  readonly from: End
  readonly to: End
  readonly last: Option.Option<number>
}

const isTuple = (link: EditorWorkflow.Link): link is Extract<EditorWorkflow.Link, ReadonlyArray<unknown>> =>
  Array.isArray(link)

export const linkOf = (link: EditorWorkflow.Link): SavedLink =>
  isTuple(link)
    ? {
        id: link[0],
        type: typeText(link[5]),
        from: { nodeId: `${link[1]}`, slot: link[2] },
        to: { nodeId: `${link[3]}`, slot: link[4] },
        last: Option.none()
      }
    : {
        id: link.id,
        type: typeText(link["type"]),
        from: { nodeId: `${link.origin_id}`, slot: link.origin_slot },
        to: { nodeId: `${link.target_id}`, slot: link.target_slot },
        last: decodeNumber(link["parentId"])
      }

// The dots a link can be led through. Version 0.4 keeps them, and which one
// each link ends at, under `extra`; version 1 keeps them at the root, and a
// link's own `parentId`.
const decodeReroute = Schema.decodeUnknownOption(
  Schema.Struct({ id: Schema.Finite, parentId: Schema.optional(Schema.NullOr(Schema.Finite)), pos: Pair })
)
const decodeLinkEnd = Schema.decodeUnknownOption(Schema.Struct({ id: Schema.Finite, parentId: Schema.Finite }))

/** Gives the dots that a link of this file runs through, first to last. */
export const throughOf = (
  editor: EditorWorkflow.EditorWorkflow,
  scale: number
): ((link: SavedLink) => ReadonlyArray<Reroute>) => {
  const reroutes = new Map(
    Array.map(
      itemsOf(editor["reroutes"] ?? editor.extra?.["reroutes"], (item) => decodeReroute(item)),
      (reroute) => [reroute.id, reroute] as const
    )
  )
  const lastOf = new Map(
    Array.map(
      itemsOf(editor.extra?.["linkExtensions"], (item) => decodeLinkEnd(item)),
      ({ id, parentId }) => [id, parentId] as const
    )
  )
  // The link names the last, and each names the one before it.
  return ({ id, last }) => {
    const dots: Array<Reroute> = []
    const seen = new Set<number>()
    let at = lastOf.get(id) ?? Option.getOrUndefined(last)
    while (at !== undefined && !seen.has(at)) {
      seen.add(at)
      const reroute = reroutes.get(at)
      if (reroute !== undefined) {
        dots.unshift({ id: `${at}`, x: reroute.pos[0] * scale, y: reroute.pos[1] * scale })
      }
      at = reroute?.parentId ?? undefined
    }
    return dots
  }
}

const decodePresentations = Schema.decodeUnknownOption(
  Schema.Record(
    Schema.String,
    Schema.Struct({ hidden: Schema.optional(Schema.Boolean), label: Schema.optional(Schema.String) })
  )
)

/** Gives whether a link of this file is hidden, and what it was named. Files have had these since 1.61. */
export const presentationOf = ({
  extra
}: EditorWorkflow.EditorWorkflow): ((link: SavedLink) => Pick<Link, "hidden" | "name">) => {
  const presentations = Option.getOrElse(decodePresentations(extra?.["linkPresentation"]), () => ({}))
  return ({ id }) => {
    const own = Record.get(presentations, `${id}`)
    return {
      hidden: Option.exists(own, ({ hidden }) => hidden === true),
      name: Option.flatMap(own, ({ label }) => decodeText(String.trim(label ?? "")))
    }
  }
}
