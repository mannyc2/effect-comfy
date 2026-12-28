/** Which model files a recorded node names, and where the model that it used is from. */
import { Array, Option, Predicate, Record } from "effect"
import { isLink } from "../../internal/apiGraph.ts"
import { isModelFile } from "../../internal/modelFiles.ts"
import type { Load } from "../RunInside.ts"
import type { RecordedNode, RunRecord } from "../RunRecord.ts"
import { isLoraRow } from "./hiding.ts"

const namedIn = ({ inputs }: RecordedNode): ReadonlyArray<readonly [input: string, file: string]> =>
  Array.getSomes(
    Array.map(Record.toEntries(inputs), ([input, value]) => {
      // A row of a LoRA list holds its file one level down.
      const file = isLoraRow(value) ? (value.on ? value.lora : null) : value
      return Predicate.isString(file) && isModelFile(file) ? Option.some([input, file] as const) : Option.none()
    })
  )

/** The model files of a node, in the order of its inputs. */
export const filesIn = (node: RecordedNode): ReadonlyArray<string> => Array.map(namedIn(node), ([, file]) => file)

/** Whether both could be the same model, by what the add-on calls it. */
export const isAlike = (one: Pick<Load, "kind" | "model">, other: Pick<Load, "kind" | "model">): boolean =>
  one.kind === other.kind && one.model === other.model

export type Nodes = Record.ReadonlyRecord<string, RecordedNode>

type Used = Pick<RunRecord, "workflow">

/** What each input of a node reads from. */
export const linksOf = ({ inputs }: RecordedNode): ReadonlyArray<readonly [input: string, source: string]> =>
  Array.flatMap(Record.toEntries(inputs), ([input, value]) => (isLink(value) ? [[input, value[0]] as const] : []))

/** What is reached from `start`, itself included, by going on from each to its `next`, the nearest first. */
export const reachedFrom = (start: string, next: (id: string) => ReadonlyArray<string>): ReadonlyArray<string> => {
  const found = new Set([start])
  // What is added meanwhile has its turn too.
  for (const each of found) {
    for (const other of next(each)) {
      found.add(other)
    }
  }
  return Array.fromIterable(found)
}

// What an input is called that takes a model of each kind. A guider has its model.
const inputsOf: Record.ReadonlyRecord<Load["kind"], RegExp> = {
  model: /^(?:model(?!_patch)|guider|unet|high_noise_model|low_noise_model)/i,
  clip: /^(?!.*vision).*(?:clip|text_encoder)/i,
  vae: /vae/i,
  other: /control_net|clip_vision|audio_encoder|model_patch|^(?!high_noise|low_noise).+_model/i
}
const conditioning = /^(?:positive|negative|conditioning|guider)/i
const inConditioning = /control_net|gligen/i

/** What kind of model a node asked for, when that was not noted. */
export const kindFor = (workflow: Nodes, id: string): Load["kind"] =>
  Option.getOrElse(
    Option.flatMap(Record.get(workflow, id), (node) =>
      Array.findFirst(["model", "clip", "vae", "other"] as const, (kind) =>
        Array.some(linksOf(node), ([input]) => inputsOf[kind].test(input))
      )
    ),
    () => "model"
  )

// What a loader that takes several files calls the input for that of each kind. A checkpoint has all kinds in it.
const fileInputs: Record.ReadonlyRecord<Load["kind"], RegExp> = {
  model: /^(?:ckpt|checkpoint|unet|diffusion|transformer|model)/i,
  clip: /clip|text_encoder|t5/i,
  vae: /vae/i,
  other: /control|vision|audio/i
}
const checkpoint = /^(?:ckpt|checkpoint)/i

// The file that a loader has a model from. Of several that fit, such as two text encoders, nothing tells which it was.
const fileFor = (node: RecordedNode, kind: Load["kind"]): ReadonlyArray<string> => {
  const all = namedIn(node)
  const called = (name: RegExp) => Array.filter(all, ([input]) => name.test(input))
  const own = all.length === 1 ? all : called(fileInputs[kind])
  const [one, ...more] = own.length === 0 ? called(checkpoint) : own
  return one === undefined || more.length > 0 ? [] : [one[1]]
}

export interface Origin {
  readonly loader: string
  /** The model's own last: LoRAs are put on it one after another. None when that isn't known. */
  readonly files: ReadonlyArray<string>
}

/** The loader of the model that a node used, and the files that the model is made of. */
export const originOf = (workflow: Nodes, id: string, kind: Load["kind"]): Origin => {
  const of = <A>(at: string, read: (node: RecordedNode) => ReadonlyArray<A>): ReadonlyArray<A> =>
    Option.match(Record.get(workflow, at), { onNone: () => [], onSome: (node) => read(node) })
  const files = (at: string) => of(at, (node) => filesIn(node))
  const sources = (at: string, name: RegExp) =>
    Array.flatMap(
      of(at, (node) => linksOf(node)),
      ([input, source]) => (name.test(input) ? [source] : [])
    )
  // A node that names a file itself loads that one.
  if (Array.isReadonlyArrayNonEmpty(files(id))) {
    return { loader: id, files: of(id, (node) => fileFor(node, kind)) }
  }
  let from = id
  if (kind === "other") {
    // A sampler finds its ControlNet behind the conditioning. Of several nothing tells which it was.
    const own = sources(id, inputsOf.other)
    const behind = reachedFrom(id, (at) => sources(at, conditioning))
    const [one = id, ...more] = Array.dedupe(
      own.length > 0 ? own : Array.flatMap(behind, (at) => sources(at, inConditioning))
    )
    if (one === id || more.length > 0) {
      return { loader: id, files: [] }
    }
    from = one
  }
  const before = (at: string) => Array.filter(sources(at, inputsOf[kind]), (source) => Record.has(workflow, source))
  const through = reachedFrom(from, (at) => before(at))
  // Of two models that a node takes, in turn or to make one of them, nothing tells which it was.
  const [loader = id, ...rest] = Array.filter(through, (at) => before(at).length === 0)
  if (rest.length > 0) {
    return { loader: id, files: [] }
  }
  const own = of(loader, (node) => fileFor(node, kind))
  const loras = Array.flatMap(through, (at) => (at === loader ? [] : files(at)))
  return { loader, files: own.length === 0 ? [] : Array.dedupe([...loras, ...own]) }
}

/** Whether a run used a model file that another did not. */
export const hasOthers = ({ workflow = {} }: Used, { workflow: other = {} }: Used): boolean => {
  const known = new Set(Array.flatMap(Record.values(other), (node) => filesIn(node)))
  return Array.some(Record.values(workflow), (node) => Array.some(filesIn(node), (file) => !known.has(file)))
}
