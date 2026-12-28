/** Divides the time of a run into parts, from what the add-on noted inside ComfyUI. */
import { Array, Number, Option, Order, Predicate, Record, Result } from "effect"
import type { Inside, Load, Loaded, NodeInside, Part, Span, Spent, Where } from "../RunInside.ts"
import type { RunRecord } from "../RunRecord.ts"
import { hasOthers, isAlike, kindFor, linksOf, type Nodes, originOf, reachedFrom } from "./models.ts"
import { type Stretch, stretchesOf, type Turn, turnsOf } from "./whose.ts"

type Loading = Extract<Part, { readonly _tag: "Loading" }>

// What is less of a model than this is not a load: buffers, and the like.
const smallest = 1024 * 1024

// With less than this of a model on the GPU, the rest is moved there in every step.
const whole = 0.97

// With DynamicVRAM a look at every step can find ComfyUI at the weights that are there already. From this part of the
// steps on, they come in again.
const many = 1 / 4

const whereOf = (workflow: Nodes, id: string): Where => ({
  node: id,
  classType: Option.getOrUndefined(Record.get(workflow, id))?.class_type
})

// -----------------------------------------------------------------------------
// The parts of one node
// -----------------------------------------------------------------------------

const sum = (all: ReadonlyArray<number>): number => Number.sumAll(all)

const lengthOf = ({ from, until }: Stretch): number => until - from

const middle = (all: ReadonlyArray<number>): number | undefined =>
  Array.sort(all, Order.Number)[Math.floor(all.length / 2)]

// How many steps there were, how long one took, and all of them together. A node can begin to count
// anew, stay at its last step, and leave some out.
export const stepping = (
  steps: NonNullable<NodeInside["steps"]>
): { readonly count: number; readonly each?: number; readonly ms: number } => {
  const pairs = Array.zip(steps, Array.drop(steps, 1))
  const each = middle(
    Array.flatMap(pairs, ([[one, from], [other, to]]) =>
      other > one && to >= from ? [(to - from) / (other - one)] : []
    )
  )
  const count = (steps[0]?.[0] ?? 0) + sum(Array.map(pairs, ([[one], [other]]) => (other >= one ? other - one : other)))
  const found = { count: Math.max(steps.length, Math.round(count)) }
  if (each === undefined) {
    return { ...found, ms: 0 }
  }
  // Nothing tells when a first step began. The second is told too soon after one that waited for its model (`RunTracker.Steps`).
  const lasted = Array.map(pairs, ([[one, from], [other, to]], index) =>
    other >= one ? Math.max(index === 0 ? each * (other - one) : 0, to - from) : each
  )
  return { ...found, each, ms: each + sum(lasted) }
}

// `held` is what was there when the node ended, and with DynamicVRAM the next model of the same node can have all of it.
const isNew = ({ dynamic, held, size, was }: Load): boolean =>
  held - was >= smallest || (dynamic === true && was < smallest && size >= smallest)

// The model that came in first, or the largest when all of them were there.
const mainFirst = Order.combine(
  Order.mapInput(Order.Number, ({ held, was }: Load) => was - held),
  Order.mapInput(Order.Number, ({ size }: Load) => -size)
)

const partsOf = (
  { loads, spans }: Inside,
  workflow: Nodes,
  { id, node: { read, reading, spent = {}, steps = [] } }: Turn,
  ms: number
): ReadonlyArray<Part> => {
  const node = whereOf(workflow, id)
  const { reads = 0, moves = 0, casts = 0 } = spent
  const ofNode = Array.filter(loads, (load) => load.node === id)
  const own = Array.sort(ofNode, mainFirst)
  const [main] = own
  const kind = main?.kind ?? kindFor(workflow, id)
  const others = Array.flatMap(["downloads", "compiles", "program", "waits"] as const, (what) =>
    spent[what] === undefined ? [] : [{ what, ms: spent[what] }]
  )
  const { count, each, ms: inSteps } = stepping(steps)

  // The weights of a model can come in while the next step runs, which then takes longer than the others.
  const within = (from: number, until: number, isIt: (what: Span["what"]) => boolean): number =>
    sum(
      Array.map(spans, (span) =>
        span.node === id && isIt(span.what)
          ? Math.max(0, Math.min(until, span.at + span.ms) - Math.max(from, span.at))
          : 0
      )
    )
  const nextStep = ({ at, ms: took }: Load): number =>
    Option.match(
      Array.findFirst(steps, ([, ended]) => ended > at + took),
      { onNone: () => Infinity, onSome: ([, ended]) => ended }
    )
  const arrivals = Array.map(
    Record.values(
      Array.groupBy(
        Array.filter(own, (load) => isNew(load)),
        (load) => `${nextStep(load)}`
      )
    ),
    (group) => {
      const until = nextStep(group[0])
      const from = Math.max(...Array.map(group, ({ at, dynamic, ms: took }) => (dynamic === true ? at + took : -1)))
      const began = Math.min(...Array.map(group, ({ at }) => at))
      const seen = within(began, until, (what) => what === "casts")
      return {
        seen,
        // The GPU computes the step while its last weights come, so less than was seen of them can be loading.
        // Those of another model came before.
        early:
          each === undefined || from < 0 || until === Infinity
            ? seen
            : within(began, from, (what) => what === "casts") +
              Math.max(0, until - from - each - within(from, until, (what) => what !== "casts" && what !== "other"))
      }
    }
  )
  const seen = Math.min(casts, sum(Array.map(arrivals, (arrival) => arrival.seen)))
  const early = sum(Array.map(arrivals, (arrival) => arrival.early))
  const again = Math.max(0, casts - early)
  // The first step can begin with the weights of a model that was there.
  const once = Math.max(
    seen,
    within(0, steps[0]?.[1] ?? Infinity, (what) => what === "casts")
  )
  const lacking = Array.findFirst(
    own,
    ({ dynamic, held, size }) =>
      inSteps > 0 && (dynamic === true ? casts - once >= inSteps * many : held < whole * size)
  )

  // The looks at ComfyUI count a moment too much now and then, and the parts are never more than the whole.
  let left = ms
  const take = (some: number): number => {
    const taken = Math.min(left, some)
    left -= taken
    return taken
  }
  const loading = take(reads + moves + early)
  const moving = Option.isSome(lacking) ? take(again) : 0
  const busy = Array.map(others, (other) => ({ _tag: "Busy", ms: take(other.ms), node, what: other.what }) as const)
  const stepped = Math.min(left, Math.max(0, inSteps - moving))
  // What comes before the first step and after the last counts with them, unless it is much.
  const beside = left - stepped > stepped / 10 ? left - stepped : 0
  const parts: ReadonlyArray<Part> = [
    {
      _tag: "Loading",
      ms: loading,
      nodes: [node],
      files: originOf(workflow, id, kind).files,
      kind,
      model: main?.model,
      size: main?.size,
      read,
      reading,
      gone: main?.gone === undefined ? undefined : { ...main.gone, from: main.device === "cpu" ? "memory" : "GPU" }
    },
    ...Option.match(lacking, {
      onNone: () => [],
      onSome: (load) => [
        {
          _tag: "Moving",
          ms: moving,
          node,
          kind: load.kind,
          model: load.model,
          ...(load.dynamic === true ? {} : { size: load.size, held: load.held })
        } as const
      ]
    }),
    ...busy,
    ...(each === undefined
      ? []
      : [
          {
            _tag: "Steps",
            ms: left - beside,
            node,
            steps: count,
            perStep: Math.max(0, each - moving / count)
          } as const
        ]),
    each === undefined ? { _tag: "Work", ms: left, node } : { _tag: "Work", ms: beside, node, isOutsideSteps: true }
  ]
  return Array.filter(parts, (part) => part.ms > 0)
}

// The models of which one had to leave the GPU for the other in this run, each way round.
const rivalsOf = ({ loads, out }: Inside): ReadonlyArray<readonly [Load, Load]> =>
  Array.flatMap(out, (gone) => {
    const had = Array.findFirst(loads, (load) => isAlike(load, gone) && load.device !== "cpu")
    const came = Array.findFirst(loads, (load) => load.node === gone.node && !isAlike(load, gone))
    return Option.match(Option.product(had, came), {
      onNone: () => [],
      onSome: ([one, other]) => [
        [one, other],
        [other, one]
      ]
    })
  })

const both = (one: number | undefined, other: number | undefined): number | undefined =>
  one === undefined && other === undefined ? undefined : (one ?? 0) + (other ?? 0)

// One model is loaded in several nodes: its file in one, and what goes to the GPU in the next.
const together = (inside: Inside, workflow: Nodes, parts: ReadonlyArray<Loading>): ReadonlyArray<Loading> => {
  const { nodes } = inside
  const pairs = Array.map(rivalsOf(inside), ([one, other]) => ({
    one,
    loader: originOf(workflow, one.node, one.kind).loader,
    rival: { kind: other.kind, model: other.model, files: originOf(workflow, other.node, other.kind).files }
  }))
  const [known, made] = Array.partition(parts, (part) =>
    Record.has(workflow, part.nodes[0].node) ? Result.succeed(part) : Result.fail(part)
  )
  const loaderOf = (part: Loading): string => originOf(workflow, part.nodes[0].node, part.kind).loader
  // A node that was made while the prompt ran, in a loop say, is not in the workflow, and its model is told by its class.
  const alike = (part: Loading): string => {
    const { kind, model } = part
    return model === undefined
      ? loaderOf(part)
      : Option.match(
          Array.findFirst(known, (other) => isAlike(part, other)),
          { onNone: () => `${kind} ${model}`, onSome: (other) => loaderOf(other) }
        )
  }
  return Array.map(
    Record.toEntries(
      Array.groupBy([...known, ...made], (part) =>
        Record.has(workflow, part.nodes[0].node) ? loaderOf(part) : alike(part)
      )
    ),
    ([loader, [first, ...rest]]) => {
      const all = Array.reduce(rest, first, (before, part) => {
        // The model that samples says more of a checkpoint than the text encoder next to it.
        const larger = (part.size ?? 0) > (before.size ?? 0) ? part : before
        const { files, kind, model, size } = larger
        const loras = Array.union(Array.dropRight(before.files, 1), Array.dropRight(part.files, 1))
        return {
          ...before,
          ms: before.ms + part.ms,
          nodes: Array.appendAll(before.nodes, part.nodes),
          files: files.length === 0 ? files : [...loras, ...Array.takeRight(files, 1)],
          kind,
          model,
          size,
          read: both(before.read, part.read),
          reading: both(before.reading, part.reading),
          gone: larger.gone
        }
      })
      // Without what its loader gave, nothing of it was left anywhere.
      const gone = Option.match(
        Option.flatMap(Record.get(nodes, loader), ({ had }) => Option.fromUndefinedOr(had)),
        { onNone: () => all.gone, onSome: (had) => ({ ...had, from: "memory" as const }) }
      )
      // Another run's model can have driven it away before the two of this one met.
      const pair = Array.findFirst(
        pairs,
        ({ loader: from, one, rival }) =>
          gone?.from === "GPU" &&
          from === loader &&
          one.kind === all.kind &&
          (gone.for === undefined || isAlike(gone.for, one) || isAlike(gone.for, rival))
      )
      return { ...all, gone, rival: Option.getOrUndefined(pair)?.rival }
    }
  )
}

// -----------------------------------------------------------------------------
// All of it
// -----------------------------------------------------------------------------

const longestFirst = <A extends { readonly ms: number }>(all: ReadonlyArray<A>): ReadonlyArray<A> =>
  Array.sortWith(all, ({ ms }) => -ms, Order.Number)

// The nodes that read from each.
const readersIn = (workflow: Nodes): ((id: string) => ReadonlyArray<string>) => {
  const links = Array.groupBy(
    Array.flatMap(Record.toEntries(workflow), ([reader, node]) =>
      Array.map(linksOf(node), ([, source]) => ({ source, reader }))
    ),
    ({ source }) => source
  )
  return (id) =>
    Array.map(
      Option.getOrElse(Record.get(links, id), () => []),
      ({ reader }) => reader
    )
}

type Noted = Pick<RunRecord, "inside" | "workflow">

// The nodes that ran, how long the worker was in each, and between them.
const timesOf = (inside: Inside) => {
  const turns = turnsOf(inside)
  const [between, inNodes] = Array.partition(stretchesOf(turns, inside.ms), (stretch) =>
    stretch.id === undefined
      ? Result.succeed(lengthOf(stretch))
      : Result.fail({ id: stretch.id, ms: lengthOf(stretch) })
  )
  const own = Record.map(
    Array.groupBy(inNodes, ({ id }) => id),
    (stretches) => sum(Array.map(stretches, (stretch) => stretch.ms))
  )
  return {
    turns,
    between: sum(between),
    ownOf: (id: string): number => Option.getOrElse(Record.get(own, id), () => 0)
  }
}

export const divided = ({
  inside,
  queued,
  running,
  workflow = {}
}: Noted & Pick<RunRecord, "queued" | "running">): Option.Option<Spent> => {
  if (inside === undefined || inside.ms === 0 || Record.isEmptyReadonlyRecord(inside.nodes)) {
    return Option.none()
  }
  // Without some of the nodes, their time would pass for ComfyUI's own.
  if (Array.contains(inside.off, "nodes")) {
    return Option.none()
  }
  const { ms } = inside
  const { between, ownOf, turns } = timesOf(inside)
  const readersOf = readersIn(workflow)
  const [loading, rest] = Array.partition(
    Array.flatMap(turns, (turn) => partsOf(inside, workflow, turn, ownOf(turn.id))),
    (part) => (Predicate.isTagged(part, "Loading") ? Result.succeed(part) : Result.fail(part))
  )
  return Option.some({
    ms,
    ...(queued === undefined || running === undefined ? {} : { waited: Math.max(0, running - queued) }),
    parts: longestFirst([
      ...together(inside, workflow, loading),
      ...rest,
      ...(between > 0 ? [{ _tag: "Between", ms: between } as const] : [])
    ]),
    again: longestFirst(
      Array.flatMap(turns, ({ id, node: { had } }) =>
        had === undefined ? [] : [{ ...whereOf(workflow, id), ms: ownOf(id), gone: had }]
      )
    ),
    always: longestFirst(
      Array.flatMap(turns, ({ id, node: { check } }) => {
        const withReaders = reachedFrom(id, readersOf)
        return check === undefined
          ? []
          : [{ ...whereOf(workflow, id), ms: sum(Array.map(withReaders, (each) => ownOf(each))), check }]
      })
    )
  })
}

/** How long loading models held up each node, and other things that are not its work, once all of it was noted. */
export const heldUpIn = ({
  inside,
  workflow = {}
}: Noted): Record.ReadonlyRecord<string, { readonly loading: number; readonly busy: number }> => {
  if (inside === undefined) {
    return {}
  }
  const { ownOf, turns } = timesOf(inside)
  return Record.fromEntries(
    Array.flatMap(turns, (turn) => {
      const parts = partsOf(inside, workflow, turn, ownOf(turn.id))
      const took = (tag: Part["_tag"]) => sum(Array.map(parts, (part) => (Predicate.isTagged(part, tag) ? part.ms : 0)))
      return turn.node.ms === undefined ? [] : [[turn.id, { loading: took("Loading"), busy: took("Busy") }] as const]
    })
  )
}

export const loadedIn = (records: ReadonlyArray<Noted & Pick<RunRecord, "promptId">>): Loaded => {
  const byPrompt = new Map(Array.map(records, (record) => [record.promptId, record] as const))
  // What a run with the same models drove away does not fit beside them, in whatever order they come.
  const isForOthers = (record: Noted, { gone }: Loading): boolean => {
    if (gone?.from !== "memory" || gone.why !== "room" || gone.by === undefined) {
      return false
    }
    const other = byPrompt.get(gone.by)
    return other !== undefined && hasOthers(other, record)
  }
  return Array.reduce(records, { runs: 0, ms: 0, loading: 0, again: 0 }, (before, record) =>
    Option.match(divided(record), {
      onNone: () => before,
      onSome: ({ ms, parts }) => {
        const loads = Array.filter(parts, (part) => Predicate.isTagged(part, "Loading"))
        const again = Array.filter(loads, (part) => isForOthers(record, part))
        return {
          runs: before.runs + 1,
          ms: before.ms + ms,
          loading: before.loading + sum(Array.map(loads, (part) => part.ms)),
          again: before.again + sum(Array.map(again, (part) => part.ms))
        }
      }
    })
  )
}
