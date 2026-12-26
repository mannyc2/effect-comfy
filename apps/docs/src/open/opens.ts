/** Opens the workflows that someone gives the page: what `Opening.ts` asks for. */
import { Array, Effect, Option, Record, Schema, String } from "effect"
import { Digest } from "effect/crypto"
import { EditorWorkflow, NodeSpec } from "effect-comfy/workflow"
import { Text } from "effect-diagram"
import { once } from "../app/once.ts"
import { Collection, type Settings, Usage } from "../data/Collection.ts"
import type { Arrangement, Doc, Point } from "../data/Doc.ts"
import type { Card } from "../data/Opened.ts"
import type { Shown } from "../data/Original.ts"
import { reader } from "../data/Pages.ts"
import type { Placements } from "../data/Placements.ts"
import { KnownFiles } from "../describe/family.ts"
import { Likeness } from "../describe/likeness.ts"
import { showing } from "../describe/showing.ts"
import { taskOf } from "../describe/task.ts"
import { arranged } from "../engine/arranged.ts"
import { type Changes, changed, none } from "../engine/changes.ts"
import type { Specs } from "../engine/code.ts"
import { open } from "../engine/open.ts"
import * as Typefaces from "../engine/typefaces.ts"
import { type Api, settingsOf } from "../estimate/settings.ts"
import { describe, othersFrom } from "./describe.ts"
import { CannotRead } from "./files.ts"
import { guess, withoutNames } from "./guess.ts"
import { type Given, itsPicture, noPicture, NotOpen, Opening } from "./Opening.ts"
import { problemsOf } from "./problems.ts"
import { read } from "./read.ts"
import { sizeIn, thumbnail } from "./still.ts"

interface Entry {
  readonly editor: EditorWorkflow.EditorWorkflow
  /** The classes whose values got their names here, which the file is not to have. */
  readonly named: ReadonlyArray<string>
  readonly workflow: Api
  readonly specs: Specs
  readonly definitions: NodeSpec.ObjectInfo
  /** The classes that this site doesn't know. */
  readonly unknown: ReadonlyArray<string>
  readonly shown: ReadonlyArray<Shown>
  /** Where each layout that someone asked for has put everything. */
  readonly placed: ReadonlyMap<Arrangement, Placements>
}

const groupNodes =
  "An old version of ComfyUI saved this with group nodes. Open it in ComfyUI once and save it again. Its editor turns them into subgraphs, which this site can show."

const cannotConvert = (error: EditorWorkflow.ConversionFailed): CannotRead =>
  new CannotRead({
    reason: Array.some(error.problems, ({ _tag }) => _tag === "GroupNodes") ? groupNodes : error.message
  })
const cannot = ({ message }: { readonly message: string }): CannotRead => new CannotRead({ reason: message })

const round = (value: number): number => Math.round(value * 10) / 10
const across = 160

/** The outer canvas, small. */
const mapOf = ({ levels: [{ box, nodes, wires }] }: Doc): Card["map"] => {
  const scale = across / Math.max(1, box.width)
  const place = ({ x, y }: Point): string => `${round((x - box.x) * scale)} ${round((y - box.y) * scale)}`
  const byId = new Map(Array.map(nodes, (node) => [node.id, node] as const))
  return {
    width: across,
    height: round(box.height * scale),
    boxes: Array.map(nodes, ({ box: { height, width, x, y }, header }) => ({
      x: round((x - box.x) * scale),
      y: round((y - box.y) * scale),
      width: round(width * scale),
      height: round(height * scale),
      color: header
    })),
    wires: Array.getSomes(
      Array.map(wires, ({ color, from, to }) =>
        Option.gen(function* () {
          const output = yield* Array.get(byId.get(from.node)?.outputs ?? [], from.output)
          const input = yield* Array.findFirst(byId.get(to.node)?.inputs ?? [], ({ key }) => key === to.key)
          const start = yield* Option.fromUndefinedOr(output.socket)
          const end = yield* Option.fromUndefinedOr(input.socket)
          const middle = (start.x + end.x) / 2
          return {
            color,
            path: `M${place(start)}C${place({ x: middle, y: start.y })} ${place({ x: middle, y: end.y })} ${place(end)}`
          }
        })
      )
    )
  }
}

const sizeOf = ({ height = 1024, width = 1024 }: Settings) => ({ width, height })

/** The node that shows what the workflow makes gets the picture that came with it, or room for one. */
const shownIn = (workflow: Api, own: Option.Option<{ readonly width: number; readonly height: number }>) => {
  const href = Option.isSome(own) ? itsPicture : noPicture
  const size = Option.getOrElse(own, () => sizeOf(settingsOf(workflow)))
  return Option.toArray(
    Option.map(
      // A run in the page paints a picture from words, and can make nothing else.
      Option.filter(showing(workflow), () => Option.isSome(own) || taskOf(workflow) === "image"),
      (node): Shown => ({ node, href, ...size })
    )
  )
}

const knownFrom = (definitions: NodeSpec.ObjectInfo) => ({
  definitions,
  specs: NodeSpec.fromObjectInfo(definitions)
})
const noOthers = othersFrom({
  collection: { source: "", recipes: [] },
  likeness: { features: [], recipes: [] },
  usage: [],
  files: {}
})

export const layer = Opening.toLayer(
  Effect.gen(function* () {
    const { digestHex } = yield* Digest.Digest
    const definitionsOf = yield* reader(NodeSpec.ObjectInfo)
    const collectionOf = yield* reader(Collection)
    const likenessOf = yield* reader(Likeness)
    const usageOf = yield* reader(Schema.Array(Usage))
    const filesOf = yield* reader(KnownFiles)
    // A workflow can be shown without them, from what it says itself.
    const known = Effect.orElseSucceed(
      yield* once(Effect.map(definitionsOf("nodes"), (definitions) => knownFrom(definitions))),
      () => knownFrom({})
    )
    const others = Effect.orElseSucceed(
      yield* once(
        Effect.all(
          {
            collection: collectionOf("collection"),
            likeness: likenessOf("likeness"),
            usage: usageOf("usage"),
            files: filesOf("files")
          },
          { concurrency: "unbounded" }
        ).pipe(Effect.map((all) => othersFrom(all)))
      ),
      () => noOthers
    )
    const typefaces = yield* Typefaces.orRough
    const entries = new Map<string, Entry>()
    const entryOf = (id: string) => Effect.mapError(Effect.fromNullishOr(entries.get(id)), () => new NotOpen({ id }))

    const drawn = Effect.fnUntraced(
      function* (entry: Entry, changes: Changes, arrangement: Arrangement) {
        const { definitions, placed, unknown, workflow, ...rest } = entry
        const { doc, placements: found } = yield* open({
          ...rest,
          workflow,
          guessed: unknown,
          changes,
          arrangement,
          placements: placed.get(arrangement) ?? {}
        })
        const problems = yield* problemsOf({ workflow: changed(workflow, changes), definitions, guessed: unknown })
        return { doc: { ...doc, ...(Array.isReadonlyArrayNonEmpty(problems) && { problems }) }, found }
      },
      Effect.mapError((each) => cannot(each)),
      (drawing) => Effect.provideServiceEffect(drawing, Text.Fonts, typefaces)
    )

    const Open = Effect.fnUntraced(function* ({ at, bytes, isOnDisk, name, tidy }: Given) {
      const { definitions, specs: all } = yield* known
      const { editor: saved, isResult } = yield* read(bytes, () => Effect.succeed(all))
      const { definitions: told, editor, named } = guess(saved, all)
      const specs = { ...all, ...NodeSpec.fromObjectInfo(told) }
      const workflow = yield* Effect.mapError(EditorWorkflow.toApi(editor, specs), (one) => cannotConvert(one))
      const classes = new Set(EditorWorkflow.classTypes(editor))
      const size = isResult ? sizeIn(bytes) : Option.none()
      const entry: Entry = {
        editor,
        named,
        workflow,
        specs,
        definitions: Record.filter({ ...definitions, ...told }, (_, each) => classes.has(each)),
        unknown: Record.keys(told),
        shown: shownIn(workflow, size),
        placed: new Map(tidy === undefined ? [] : [["tidy", tidy]])
      }
      // The address of its page has this, which the site's server gets, so it says nothing of the file's name.
      const id = String.slice(yield* Effect.orDie(digestHex(Digest.sha256, bytes)), 0, 12)
      entries.set(id, entry)
      const { doc } = yield* drawn(entry, none, tidy === undefined ? "saved" : "tidy")
      const page = describe({
        id,
        file: name,
        isOnDisk,
        at,
        isResult,
        editor,
        workflow,
        unknown: entry.unknown,
        doc,
        size: Option.getOrElse(size, () => sizeOf(settingsOf(workflow))),
        others: yield* others
      })
      const picture = isResult ? yield* thumbnail(bytes) : Option.none()
      const card: Card = {
        id,
        file: name,
        at,
        recipe: page.recipe,
        map: mapOf(doc),
        ...Record.getSomes({ picture })
      }
      return { card, page }
    })

    return Opening.of({
      Open,
      Draw: Effect.fnUntraced(function* ({ arrangement, changes, id }) {
        const entry = yield* entryOf(id)
        const { doc, found } = yield* drawn(entry, changes, arrangement)
        if (arrangement === "saved" || entry.placed.has(arrangement)) {
          return { doc }
        }
        entries.set(id, { ...entry, placed: new Map([...entry.placed, [arrangement, found]]) })
        // The shelf keeps the one that a page opens with.
        return { doc, ...(arrangement === "tidy" && { tidy: found }) }
      }),
      Write: Effect.fnUntraced(function* ({ arrangement, changes, id }) {
        const entry = yield* entryOf(id)
        const { editor, named, specs, workflow } = entry
        const written = Record.isEmptyRecord(changes)
          ? editor
          : yield* Effect.mapError(EditorWorkflow.withValues(editor, changed(workflow, changes), specs), (each) =>
              cannot(each)
            )
        const plain = withoutNames(written, named)
        if (arrangement === "saved") {
          return plain
        }
        const { doc, found } = yield* drawn(entry, changes, arrangement)
        return yield* arranged({
          editor: plain,
          workflow: changed(workflow, changes),
          specs,
          levels: doc.levels,
          placements: found
        }).pipe(
          Effect.mapError((each) => cannot(each)),
          Effect.provideServiceEffect(Text.Fonts, typefaces)
        )
      })
    })
  })
)
