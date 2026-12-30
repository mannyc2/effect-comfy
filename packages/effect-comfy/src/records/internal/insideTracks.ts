/**
 * What the add-on noted inside ComfyUI, as slices for a timeline: what the worker was busy
 * with, the steps of the nodes, and which model was in place, from when to when.
 */
import { Array, Option, Order, Record, type Schema } from "effect"
import type { Inside, Load, Moment, Out } from "../RunInside.ts"
import { isLooked } from "../RunProfile.ts"
import { isHidden, type RunRecord } from "../RunRecord.ts"
import { isAlike, originOf } from "./models.ts"
import { stepping } from "./spent.ts"
import { momentsOf } from "./whose.ts"

/** From `start` to `end`, in the time of the record. */
export interface Slice {
  readonly name: string
  readonly start: number
  readonly end: number
  readonly args: Record.ReadonlyRecord<string, Schema.Json>
}

export interface Tracks {
  readonly busy: ReadonlyArray<Slice>
  readonly steps: ReadonlyArray<Slice>
  /** Every operation of a close look (`RunProfile`). */
  readonly gpu: ReadonlyArray<Slice>
  readonly models: ReadonlyArray<Slice>
  /** The models that had to go, each at one moment. */
  readonly out: ReadonlyArray<Omit<Slice, "end">>
}

const busyWith: Record.ReadonlyRecord<Exclude<Moment["what"], "work">, string> = {
  reads: "makes a model from its file",
  moves: "puts a model in place",
  casts: "brings weights in",
  downloads: "downloads",
  compiles: "compiles",
  program: "waits for another program",
  waits: "waits for an answer"
}

type Named = Pick<Load, "kind" | "model">

// A checkpoint is the file of three models.
const partsOfFile: Record.ReadonlyRecord<Load["kind"], readonly [name: string, behindFile: string]> = {
  model: ["a model", ""],
  clip: ["a text encoder", " (text encoder)"],
  vae: ["a VAE", " (VAE)"],
  other: ["a model", ""]
}

const nameOf = ({ kind, model }: Named, file: string | undefined): string => {
  const [name, behindFile] = partsOfFile[kind]
  return file !== undefined && !isHidden(file)
    ? `${file}${behindFile}`
    : model === undefined || isHidden(model)
      ? name
      : model
}

// This computer hears of a node a moment after it began, so the one it heard of soonest
// tells when ComfyUI's clock began.
const beganAt = ({ nodes, running = 0, turns }: RunRecord, inside: Inside): number => {
  const late = Array.getSomes(
    Array.map(turns, ({ node, start }) =>
      // Of a node with several turns there are notes of one.
      Option.exists(Record.get(nodes, node), (run) => run.turns === 1)
        ? Option.map(Record.get(inside.nodes, node), ({ at }) => Math.max(0, start - at))
        : Option.none()
    )
  )
  return Option.getOrElse(Array.head(Array.sort(late, Order.Number)), () => running)
}

const stepsOf = ({ nodes }: Inside): ReadonlyArray<Slice> =>
  Array.flatMap(Record.toEntries(nodes), ([node, { steps = [] }]) => {
    const { each = 0 } = stepping(steps)
    return Array.map(steps, ([step, end], index) => ({
      name: `step ${step}`,
      // What came before the first step is no step's.
      start: steps[index - 1]?.[1] ?? Math.max(0, end - each),
      end,
      args: { node }
    }))
  })

const gpuOf = ({ profile }: Inside): ReadonlyArray<Slice> => {
  if (profile === undefined || !isLooked(profile)) {
    return []
  }
  const { at, each, names } = profile
  return Array.map(each, ([operation, from, took]) => {
    const start = at + from / 1000
    return {
      name: Option.getOrElse(Array.get(names, operation), () => "other"),
      start,
      end: start + took / 1000,
      args: {}
    }
  })
}

// A model that was in place: how much of it is `left`, and since when none is.
interface Place {
  readonly load: Load
  readonly file: string | undefined
  readonly start: number
  left: number
  end?: number
}

// What came in made room for itself, so it is not what had to go just then.
const isComingIn = ({ at, ms, node }: Load, gone: Out): boolean => node === gone.node && gone.at <= at + ms + 1

// Of a model that had to go only its class is noted. Of two alike it is taken for the one that was
// there longer, and when neither was seen to come in, it is one from before the run.
const placesOf = ({ workflow = {} }: RunRecord, { loads, ms, out }: Inside): Pick<Tracks, "models" | "out"> => {
  const places: Array<Place> = []
  const came = (load: Load): void => {
    const file = Option.getOrUndefined(Array.last(originOf(workflow, load.node, load.kind).files))
    const before = Array.filter(places, (each) => isAlike(each.load, load) && each.file === file)
    const there = Array.findFirst(before, ({ end }) => end === undefined)
    if (Option.isSome(there)) {
      there.value.left = load.held
      return
    }
    // One that ComfyUI had already is there from the run's beginning.
    places.push({ load, file, left: load.held, start: load.was > 0 && before.length === 0 ? 0 : load.at })
  }
  const went = (gone: Out): Tracks["out"][number] => {
    const place = Array.findFirst(
      places,
      ({ end, load }) => end === undefined && isAlike(load, gone) && !isComingIn(load, gone)
    )
    if (Option.isSome(place)) {
      place.value.left -= gone.freed
      // A part of it can go alone.
      if (place.value.left <= gone.freed / 100) {
        place.value.end = gone.at
      }
    }
    return {
      name: `${nameOf(gone, Option.getOrUndefined(place)?.file)} had to go`,
      start: gone.at,
      args: { node: gone.node, bytes: gone.freed }
    }
  }
  const moments: ReadonlyArray<{ readonly at: number; readonly tell: () => Tracks["out"] }> = [
    ...Array.map(loads, (load) => ({
      at: load.at,
      tell: () => {
        came(load)
        return []
      }
    })),
    ...Array.map(out, (gone) => ({ at: gone.at, tell: () => [went(gone)] }))
  ]
  const inOrder = Array.sortWith(moments, ({ at }) => at, Order.Number)
  const told = Array.flatMap(inOrder, ({ tell }) => tell())
  return {
    models: Array.map(places, ({ end = ms, file, load, start }) => ({
      name: nameOf(load, file),
      start,
      end,
      args: { node: load.node, device: load.device, bytes: load.size, inPlace: load.held }
    })),
    out: told
  }
}

export const tracksOf = (record: RunRecord, inside: Inside): Tracks => {
  const began = beganAt(record, inside)
  const later = (slices: ReadonlyArray<Slice>): ReadonlyArray<Slice> =>
    Array.map(slices, (slice) => ({ ...slice, start: began + slice.start, end: began + slice.end }))
  const { models, out } = placesOf(record, inside)
  return {
    busy: later(
      Array.flatMap(momentsOf(inside), ({ at, ms, node, what }) =>
        what === "work" ? [] : [{ name: busyWith[what], start: at, end: at + ms, args: { node } }]
      )
    ),
    steps: later(stepsOf(inside)),
    gpu: later(gpuOf(inside)),
    models: later(models),
    out: Array.map(out, (each) => ({ ...each, start: began + each.start }))
  }
}
