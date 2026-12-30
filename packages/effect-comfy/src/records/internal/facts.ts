/**
 * A recorded run, read for holding it against others.
 *
 * Whoever has a few hundred runs has the same nodes in most of them. Runs that
 * are read together share those, so that two of them are compared by looking at
 * what is not shared.
 */
import { Array, Option, Order, Predicate, Record } from "effect"
import { isLink } from "../../internal/apiGraph.ts"
import { isModelFile } from "../../internal/modelFiles.ts"
import type { Patch } from "../RunHistory.ts"
import { isHidden, type RecordedNode, type RunId, type RunRecord } from "../RunRecord.ts"
import { isLoraRow } from "./hiding.ts"
import { isApplied, isLora, type Kind, kindOf, rowless, timeText } from "./inputs.ts"
import { type End, isLate, isSameEnd, readPrompts, sawEnd, type Sent } from "./sent.ts"
import { type Link, type Shape, shaping, type Wired } from "./shapes.ts"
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
  /** The files and the hidden texts it was given, as one text. They tell it from others of its class. */
  readonly holds: string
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

export interface Facts extends Sent {
  /** What its prompt gave is black, or some of what it gave before it failed. */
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
  /** None when its times don't say how long it took. */
  readonly timing: Option.Option<Timing>
}

/** Whether a run gave what was asked for. */
export const isGood = ({ isBlack, run }: Facts): boolean => Predicate.isTagged(run.outcome, "Succeeded") && !isBlack

/** Whether it is the one that counts of the runs of its prompt, which are one result. */
export const isCounted = ({ counted, run }: Facts): boolean => counted === run.id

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

const isOff = (value: Json): boolean => Predicate.isObject(value) && isLoraRow(value) && !isApplied(value)

// A row of a LoRA list that is switched off does as much as one that is not there.
const withoutOff = (inputs: Inputs): Inputs => {
  for (const value of inputs.values()) {
    if (isOff(value)) {
      return new Map(Array.filter(Array.fromIterable(inputs), ([, each]) => !isOff(each)))
    }
  }
  return inputs
}

const workOf = (inputs: Iterable<readonly [string, Json]>, kinds: ReadonlyMap<string, Kind>): string => {
  let text = ""
  for (const [input, value] of inputs) {
    const counts = timeText(kinds.get(input) ?? "other", value)
    text += counts === "" ? "" : `\n${rowless(input, value)} ${counts}`
  }
  return text
}

const machineOf = ({ server = {} }: RunRecord): string | undefined =>
  server.devices === undefined ? undefined : textOf([server.url, server.backend, server.devices])

/** The nodes that these read from, through any number of links, and these themselves. Only through some inputs, when told which. */
export const upstream = (
  byId: ReadonlyMap<string, Pick<Wired, "links">>,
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

const linksIn = (inputs: Iterable<readonly [string, Json]>): ReadonlyMap<string, Link> =>
  new Map(
    Array.flatMap(Array.fromIterable(inputs), ([input, value]): ReadonlyArray<readonly [string, Link]> =>
      isLink(value) ? [[input, value]] : []
    )
  )

const inputsWith = (patch: Patch, { id, inputs }: Node): Inputs =>
  new Map([
    ...inputs,
    ...Option.match(Record.get(patch, id), { onNone: () => [], onSome: (set) => Record.toEntries(set.inputs) })
  ])

// The nodes that these read from once their workflow is patched, and these themselves.
const upstreamWith = ({ nodes }: Facts, patch: Patch, ids: ReadonlyArray<string>): ReadonlySet<string> =>
  upstream(new Map(Array.map(nodes, (node) => [node.id, { links: linksIn(inputsWith(patch, node)) }])), ids)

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
export const hasResult = ({ run }: Pick<Facts, "run">, id: string): boolean =>
  Record.has(run.nodes, id) || Array.contains(run.cached, id)

/**
 * Whether a run that worked had lost contact by then, and heard of its end later. ComfyUI runs a node for what reads from
 * it. When a node ran and nothing of that is there, the run missed it, and all the time since counts as that of the node.
 */
export const missedEnd = (own: Pick<Facts, "run" | "shape">): boolean =>
  Predicate.isTagged(own.run.outcome, "Succeeded") &&
  Array.some(Record.keys(own.run.nodes), (id) => {
    const readers = own.shape.readers.get(id) ?? []
    return readers.length > 0 && !Array.some(readers, (reader) => hasResult(own, reader.id))
  })

/** Someone's runs. */
export interface Runs {
  /** The newest first: an id begins with when its run started. */
  readonly byId: ReadonlyMap<RunId, Facts>
  /** When they saw a prompt end, by the prompt's id. */
  readonly ends: ReadonlyMap<string, ReadonlyArray<End>>
  /** What a prompt can have been for, by its id, when nobody knows that of one of its runs. */
  readonly jobs: ReadonlyMap<string, ReadonlyArray<Facts>>
  /** A run as it would have been with its workflow patched, without the nodes that would not run any more. */
  readonly patched: (own: Facts, patch: Patch) => Facts
}

/** Reads all of someone's runs. */
export const readAll = (records: ReadonlyArray<RunRecord>, isBlackRun: (run: RunRecord) => boolean): Runs => {
  const known = new Map<string, Node>()
  const shapes = new Map<string, Shape>()
  const texts = new Map<string, string>()
  const shapeOf = shaping()

  // Two texts that are the same are one then, and need no more than a look to compare.
  const shared = (parts: ReadonlyArray<string>): string => {
    const text = Array.join(Array.sort(parts, Order.String), "\n\n")
    const same = texts.get(text)
    if (same === undefined) {
      texts.set(text, text)
    }
    return same ?? text
  }

  const nodeOf = (id: string, classType: string, all: Inputs): Node => {
    const inputs = withoutOff(all)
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
    const links = linksIn(inputs)
    const kinds = new Map(Array.map(entries, ([input, value]) => [input, kindOf(classType, input, value)]))
    const node: Node = {
      id,
      classType,
      inputs,
      links,
      kinds,
      models: Array.flatMap(entries, ([input, value]) =>
        Predicate.isString(value) && isModelFile(value) && !isLora(input, value) ? [value] : []
      ),
      holds: Array.join(
        Array.flatMap(entries, ([, value]) =>
          Predicate.isString(value) && (isModelFile(value) || isHidden(value)) ? [value] : []
        ),
        "\n"
      ),
      place: Array.join(
        [name, ...Array.map(Array.fromIterable(links), ([input, link]) => `${input} ${valueText(link)}`)],
        "\n"
      ),
      work: workOf(
        Array.filter(entries, ([, value]) => !isLink(value)),
        kinds
      )
    }
    known.set(text, node)
    return node
  }

  const factsOf = (sent: Sent & Pick<Facts, "holders" | "isBlack" | "seeds">, nodes: ReadonlyArray<Node>): Facts => {
    const byId = new Map(Array.map(nodes, (node) => [node.id, node]))
    const places = Array.join(
      Array.map(nodes, ({ place }) => place),
      "\n\n"
    )
    const shape = shapes.get(places) ?? shapeOf(nodes)
    shapes.set(places, shape)
    const files = new Set(Array.flatMap(nodes, ({ models }) => models))
    return {
      ...sent,
      shape,
      nodes,
      byId,
      // Where a node is instead of its id, which can be another one the next time.
      work: shared(Array.zipWith(shape.places, nodes, ({ whole }, { work }) => `${whole}${work}`)),
      files,
      models: shared(Array.fromIterable(files)),
      machine: machineOf(sent.run),
      timing: isLate(sent) || missedEnd({ run: sent.run, shape }) ? Option.none() : timingOf(sent.run, byId)
    }
  }

  const read = (sent: Sent, isBlack: boolean): Facts => {
    const { workflow = {} } = sent.run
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
    const holders = new Map(
      Array.flatMap(Record.toEntries(workflow), ([id, { class_type: classType }]) => {
        const value = held.get(id)
        return value === undefined
          ? []
          : [[id, { classType, value: given(held, value).value, feeds: feeds.get(id) ?? [] }] as const]
      })
    )
    return factsOf({ ...sent, isBlack, seeds, holders }, nodes)
  }

  const newestFirst = Array.sortWith(records, ({ id }) => id, Order.flip(Order.String))
  const { ends, jobs, sent } = readPrompts(newestFirst)
  const black = Array.flatMap(sent, (each, at) => {
    const run = newestFirst[at]
    return run !== undefined && sawEnd(run) && isBlackRun(run) ? [each] : []
  })
  // What one run of a prompt gave is what the others of it did. One that saw another end followed it once it was sent again.
  const isBlack = ({ run, sender }: Sent): boolean =>
    Array.some(black, (each) => each.sender === sender && isSameEnd(each.run, run))

  return {
    byId: new Map(Array.map(sent, (each) => [each.run.id, read(each, isBlack(each))])),
    ends,
    jobs: new Map(
      Array.map(Array.fromIterable(jobs), ([promptId, each]) => [promptId, Array.map(each, (job) => read(job, false))])
    ),
    patched: (own, patch) => {
      const needed = runningWith(own, patch)
      // What was wrong with a node may not be any more.
      const leftOut = Array.filter(own.run.leftOut ?? [], ({ node = "" }) => !Record.has(patch, node))
      return factsOf(
        { ...own, isBlack: false, run: { ...own.run, leftOut } },
        Array.map(
          Array.filter(own.nodes, ({ id }) => needed.has(id)),
          (node) => (Record.has(patch, node.id) ? nodeOf(node.id, node.classType, inputsWith(patch, node)) : node)
        )
      )
    }
  }
}
