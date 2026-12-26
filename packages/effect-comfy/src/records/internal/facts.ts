/**
 * A recorded run, read for holding it against others.
 *
 * Whoever has a few hundred runs has the same nodes in most of them. Runs that
 * are read together share those, so that two of them are compared by looking at
 * what is not shared.
 */
import { Array, DateTime, Option, Order, Predicate, Record } from "effect"
import { isLink } from "../../internal/apiGraph.ts"
import { isModelFile } from "../../internal/modelFiles.ts"
import type { Patch } from "../RunHistory.ts"
import { Outcome, type RecordedNode, type RunId, type RunRecord } from "../RunRecord.ts"
import { isLora, type Kind, kindOf, timeText } from "./inputs.ts"
import { type Link, numbering, type Shape, shapeOf, type Wired } from "./shapes.ts"
import { type Timing, timingOf } from "./timing.ts"
import { type Json, textOf, valueText } from "./values.ts"

type Inputs = ReadonlyMap<string, Json>

/** A node that does something: not one that only holds a value for others. */
export interface Node extends Wired {
  /** What its inputs were given, but for its seeds. */
  readonly inputs: Inputs
  /** What each of them can do. */
  readonly kinds: ReadonlyMap<string, Kind>
  /** The model files it names, without those of LoRAs. */
  readonly models: ReadonlyArray<string>
  /** Its place, and what of it can make it take longer, each as one text. */
  readonly place: string
  readonly work: string
}

/** An input of a node. */
export interface Spot {
  readonly node: string
  readonly input: string
}

/** A node that only holds a value, and the inputs that have it from there. */
export interface Holder {
  readonly classType: string
  readonly value: Json
  readonly feeds: ReadonlyArray<Spot>
}

export interface Facts {
  /** With what the other runs of its prompt know of it. */
  readonly run: RunRecord
  /** What its prompt gave is black. */
  readonly isBlack: boolean
  readonly shape: Shape
  /** In the order of the shape. */
  readonly nodes: ReadonlyArray<Node>
  readonly byId: ReadonlyMap<string, Node>
  /** The seeds of each node that has some, by input. */
  readonly seeds: ReadonlyMap<string, Inputs>
  readonly holders: ReadonlyMap<string, Holder>
  /** What all of it had to do, as one text. It is the same for two runs of which neither had more to do. */
  readonly work: string
  /** The model files, and the same as one text. Not those of LoRAs, which change no more than how a model looks. */
  readonly files: ReadonlySet<string>
  readonly models: string
  /** Which ComfyUI it ran on, and on which GPU. Not known when ComfyUI never said. */
  readonly machine: string | undefined
  readonly timing: Option.Option<Timing>
}

/** Whether a run gave what was asked for. */
export const isGood = ({ isBlack, run }: Facts): boolean => Predicate.isTagged(run.outcome, "Succeeded") && !isBlack

const isSeed = (input: string): boolean => /(?:^|_)seed$/.test(input)

// What a node is called that only holds a value, and the one input of it: ComfyUI's `PrimitiveInt`, and
// what node packs have of the kind. One that turns its value round has such an input too.
const holderNames =
  /^(?:primitive|showtext)|\b(?:bool(?:ean)?|float|int(?:eger)?|number|seed|string|text(?:box)?)(?: ?(?:constant|literal|multiline|node|\(rgthree\)))*$/i
const heldNames = /^(?:bool|boolean|float|int|integer|number|prompt|seed|string|text|value)$/i

const heldBy = ({ class_type: classType, inputs }: RecordedNode): Option.Option<Json> => {
  const [first, ...others] = Record.toEntries(inputs)
  return first !== undefined && others.length === 0 && heldNames.test(first[0]) && holderNames.test(classType)
    ? Option.some(first[1])
    : Option.none()
}

// More than any workflow has in a row. A broken one can go round.
const farthest = 100

// What an input was given, past the nodes that only hold a value, and which of those it has it from.
const given = (held: Inputs, value: Json): { readonly value: Json; readonly from: ReadonlyArray<string> } => {
  const from = Array.empty<string>()
  let found = value
  for (let hops = 0; hops < farthest && Array.isArray(found) && isLink(found); hops++) {
    const next = held.get(found[0])
    if (next === undefined) {
      break
    }
    from.push(found[0])
    found = next
  }
  return { value: found, from }
}

const workOf = (inputs: Iterable<readonly [string, Json]>, kinds: ReadonlyMap<string, Kind>): string => {
  let text = ""
  for (const [input, value] of inputs) {
    const counts = timeText(kinds.get(input) ?? "other", value)
    text += counts === "" ? "" : `\n${input} ${counts}`
  }
  return text
}

const machineOf = ({ server = {} }: RunRecord): string | undefined =>
  server.devices === undefined ? undefined : textOf([server.url, server.backend, server.devices])

/** The nodes that these read from, through any number of links, and these themselves. Only through some inputs, when told which. */
export const upstream = (
  byId: ReadonlyMap<string, Wired>,
  ids: ReadonlyArray<string>,
  isMeant: (input: string, source: string) => boolean = () => true
): ReadonlySet<string> => {
  const found = new Set<string>()
  const open = [...ids]
  for (let id = open.pop(); id !== undefined; id = open.pop()) {
    if (!found.has(id)) {
      found.add(id)
      for (const [input, [source]] of byId.get(id)?.links ?? []) {
        if (isMeant(input, source)) {
          open.push(source)
        }
      }
    }
  }
  return found
}

// The nodes that these read from once their workflow is patched, and these themselves.
const upstreamWith = ({ byId }: Facts, patch: Patch, ids: ReadonlyArray<string>): ReadonlySet<string> => {
  const found = new Set<string>()
  const open = [...ids]
  for (let id = open.pop(); id !== undefined; id = open.pop()) {
    if (!found.has(id)) {
      found.add(id)
      const set = Option.match(Record.get(patch, id), { onNone: () => ({}), onSome: ({ inputs }) => inputs })
      for (const [input, [source]] of byId.get(id)?.links ?? []) {
        if (!Record.has(set, input)) {
          open.push(source)
        }
      }
      for (const value of Record.values(set)) {
        if (isLink(value)) {
          open.push(value[0])
        }
      }
    }
  }
  return found
}

/** The nodes that run when a workflow is patched. What nothing reads from any more does not. */
export const runningWith = (own: Facts, patch: Patch): ReadonlySet<string> =>
  upstreamWith(
    own,
    patch,
    Array.flatMap(own.nodes, ({ id }) => (own.shape.readers.has(id) ? [] : [id]))
  )

/** Whether a patch has nodes read from each other in a circle, which ComfyUI refuses. */
export const goesRound = (own: Facts, patch: Patch): boolean =>
  Array.some(Record.toEntries(patch), ([id, { inputs }]) =>
    Array.some(Record.values(inputs), (value) => isLink(value) && upstreamWith(own, patch, [value[0]]).has(id))
  )

/** Whether a run has the result of a node: it ran, or came from the cache. */
export const hasResult = ({ run }: Facts, id: string): boolean =>
  Record.has(run.nodes, id) || Array.contains(run.cached, id)

/** Someone's runs. */
export interface Runs {
  /** The newest first: an id begins with when its run started. */
  readonly byId: ReadonlyMap<RunId, Facts>
  /**
   * When any of them last saw a prompt end, by the prompt's id. Several runs can be of one: a
   * program finds its prompt again, or sends it again under the same id.
   */
  readonly ends: ReadonlyMap<string, number>
  /** A run as it would have been with its workflow patched, without the nodes that would not run any more. */
  readonly patched: (own: Facts, patch: Patch) => Facts
}

// Whether it says how the prompt ended. That of a run that someone stopped can go on.
const isEnd = Outcome.isAnyOf(["Succeeded", "Failed", "Interrupted"])

const firstKnown = <A>(runs: ReadonlyArray<RunRecord>, read: (run: RunRecord) => A | undefined): A | undefined =>
  Option.getOrUndefined(Option.firstSomeOf(Array.map(runs, (run) => Option.fromUndefinedOr(read(run)))))

/**
 * Each run with what the others of its prompt know: one that only watched it, or found it finished, doesn't know what
 * it was to make. Of several, it goes by the last before it, since a prompt can be sent again under its id.
 */
const completed = (newestFirst: ReadonlyArray<RunRecord>): ReadonlyArray<RunRecord> => {
  const prompts = new Map<string, Array<RunRecord>>()
  for (const run of newestFirst) {
    if (run.promptId !== undefined) {
      const same = prompts.get(run.promptId) ?? []
      same.push(run)
      prompts.set(run.promptId, same)
    }
  }
  return Array.map(newestFirst, (run) => {
    const same = prompts.get(run.promptId ?? "") ?? []
    if (same.length < 2) {
      return run
    }
    const at = same.indexOf(run)
    const nearest = [run, ...same.slice(at + 1), ...Array.reverse(same.slice(0, at))]
    const { key, workflow } = firstKnown(nearest, (each) => (each.workflow === undefined ? undefined : each)) ?? run
    return {
      ...run,
      key,
      workflow,
      outputs: firstKnown(nearest, ({ outputs }) => outputs),
      leftOut: firstKnown(nearest, ({ leftOut }) => leftOut)
    }
  })
}

/** Reads all of someone's runs. */
export const readAll = (records: ReadonlyArray<RunRecord>, isBlack: (run: RunRecord) => boolean): Runs => {
  const known = new Map<string, Node>()
  const shapes = new Map<string, Shape>()
  const texts = new Map<string, string>()
  const numberOf = numbering()

  // Two texts that are the same are one then, and need no more than a look to compare.
  const shared = (parts: ReadonlyArray<string>): string => {
    const text = Array.join(Array.sort(parts, Order.String), "\n\n")
    const same = texts.get(text)
    if (same === undefined) {
      texts.set(text, text)
    }
    return same ?? text
  }

  const nodeOf = (id: string, classType: string, inputs: Inputs): Node => {
    const name = `${id}\n${classType}`
    let text = name
    for (const [input, value] of inputs) {
      text += `\n${input} ${valueText(value)}`
    }
    const same = known.get(text)
    if (same !== undefined) {
      return same
    }
    const entries = Array.fromIterable(inputs)
    const links = Array.flatMap(entries, ([input, value]): ReadonlyArray<readonly [string, Link]> =>
      isLink(value) ? [[input, value]] : []
    )
    const kinds = new Map(Array.map(entries, ([input, value]) => [input, kindOf(classType, input, value)]))
    const node: Node = {
      id,
      classType,
      inputs,
      links: new Map(links),
      kinds,
      models: Array.flatMap(entries, ([input, value]) =>
        Predicate.isString(value) && isModelFile(value) && !isLora(input, value) ? [value] : []
      ),
      place: Array.join([name, ...Array.map(links, ([input, link]) => `${input} ${valueText(link)}`)], "\n"),
      work: workOf(
        Array.filter(entries, ([, value]) => !isLink(value)),
        kinds
      )
    }
    known.set(text, node)
    return node
  }

  const factsOf = (
    run: RunRecord,
    isBlackOne: boolean,
    nodes: ReadonlyArray<Node>,
    { holders, seeds }: Pick<Facts, "holders" | "seeds">
  ): Facts => {
    const byId = new Map(Array.map(nodes, (node) => [node.id, node]))
    const places = Array.join(
      Array.map(nodes, ({ place }) => place),
      "\n\n"
    )
    const shape = shapes.get(places) ?? shapeOf(nodes, numberOf)
    shapes.set(places, shape)
    const files = new Set(Array.flatMap(nodes, ({ models }) => models))
    return {
      run,
      isBlack: isBlackOne,
      shape,
      nodes,
      byId,
      seeds,
      holders,
      // Where a node is instead of its id, which can be another one the next time.
      work: shared(Array.zipWith(shape.places, nodes, ({ whole }, { work }) => `${whole}${work}`)),
      files,
      models: shared(Array.fromIterable(files)),
      machine: machineOf(run),
      timing: timingOf(run, byId)
    }
  }

  const read = (run: RunRecord, isBlackOne: boolean): Facts => {
    const { workflow = {} } = run
    const sources = new Set<string>()
    for (const { inputs } of Record.values(workflow)) {
      for (const value of Record.values(inputs)) {
        if (Array.isArray(value) && isLink(value)) {
          sources.add(value[0])
        }
      }
    }
    const held = new Map<string, Json>()
    for (const [id, node] of Record.toEntries(workflow)) {
      const value = sources.has(id) ? heldBy(node) : Option.none()
      if (Option.isSome(value)) {
        held.set(id, value.value)
      }
    }
    const feeds = new Map(Array.map(Array.fromIterable(held.keys()), (id) => [id, Array.empty<Spot>()]))
    const nodes = Array.empty<Node>()
    const seeds = new Map<string, Inputs>()
    for (const [id, { class_type: classType, inputs }] of Record.toEntries(workflow)) {
      if (!held.has(id)) {
        const settings = new Map<string, Json>()
        const drawn = new Map<string, Json>()
        for (const [input, value] of Record.toEntries(inputs)) {
          const { from, value: its } = given(held, value)
          const kept = isSeed(input) ? drawn : settings
          kept.set(input, its)
          for (const holder of from) {
            feeds.get(holder)?.push({ node: id, input })
          }
        }
        nodes.push(nodeOf(id, classType, settings))
        if (drawn.size > 0) {
          seeds.set(id, drawn)
        }
      }
    }
    return factsOf(run, isBlackOne, nodes, {
      seeds,
      holders: new Map(
        Array.flatMap(Record.toEntries(workflow), ([id, { class_type: classType }]) => {
          const value = held.get(id)
          return value === undefined
            ? []
            : [[id, { classType, value: given(held, value).value, feeds: feeds.get(id) ?? [] }] as const]
        })
      )
    })
  }

  const newestFirst = Array.sortWith(records, ({ id }) => id, Order.flip(Order.String))
  const ends = new Map<string, number>()
  // A prompt can only succeed once, so what one of its runs gave is what the others did.
  const black = new Set(
    Array.flatMap(newestFirst, (run) =>
      Predicate.isTagged(run.outcome, "Succeeded") && isBlack(run) ? [run.promptId ?? run.id] : []
    )
  )
  for (const { ended = 0, outcome, promptId, startedAt } of records) {
    if (promptId !== undefined && outcome !== undefined && isEnd(outcome)) {
      ends.set(promptId, Math.max(ends.get(promptId) ?? 0, DateTime.toEpochMillis(startedAt) + ended))
    }
  }

  return {
    byId: new Map(
      Array.zipWith(newestFirst, completed(newestFirst), (run, told) => {
        const facts = read(told, black.has(run.promptId ?? run.id))
        // One that only watched may have come late, and says less than what it took.
        return [run.id, run.workflow === undefined ? { ...facts, timing: Option.none() } : facts]
      })
    ),
    ends,
    patched: (own, patch) => {
      const nodes = Array.map(own.nodes, (node) =>
        Option.match(Record.get(patch, node.id), {
          onNone: () => node,
          onSome: ({ inputs }) =>
            nodeOf(node.id, node.classType, new Map([...node.inputs, ...Record.toEntries(inputs)]))
        })
      )
      const needed = runningWith(own, patch)
      // What was wrong with a node may not be any more.
      const leftOut = Array.filter(own.run.leftOut ?? [], ({ node = "" }) => !Record.has(patch, node))
      return factsOf(
        { ...own.run, leftOut },
        false,
        Array.filter(nodes, ({ id }) => needed.has(id)),
        own
      )
    }
  }
}
