/**
 * Why a run took longer than the ones like it.
 *
 * Each node that ran is held against the same one in a run that took as long as
 * usual. It took more because it had to load a model, because its result was there
 * already in the other run, because it had more to do, or because it did the same
 * more slowly.
 */
import { Array, Number, Option, Order, Predicate, Record } from "effect"
import type { Difference, NodeTime as Told, Reason, Slow } from "../RunHistory.ts"
import { modelsOf, type RunId } from "../RunRecord.ts"
import { differencesOf, type Found, withTheirHelpers } from "./comparing.ts"
import { canResize, isAbout, isOwnText, mostPerStep, sizing } from "./costs.ts"
import { type Facts, hasResult, isGood, type Node, type Runs, upstream } from "./facts.ts"
import { isOnlyTold, stuffOf } from "./inputs.ts"
import { isSameMachine, type Other, othersOf, twinOf } from "./pairing.ts"
import { isLate } from "./sent.ts"
import type { NodeTime, Timing } from "./timing.ts"
import { isNumber } from "./values.ts"

// A run is slow from half as long again as usual, and from two seconds more.
const slowFrom = { times: 1.5, moreMs: 2_000 }

// Of fewer runs one can't say what is usual.
const fewest = 3

// What is less of the extra time than this is not worth telling.
const smallestPart = 0.1

// A step takes this many times as long when something else uses the GPU, and not by chance.
const busyFrom = 1.5

interface Timed {
  readonly facts: Facts
  readonly timing: Timing
}

/** One to go by, and which node of it each of the run's own is. */
interface TimedOther extends Timed, Other {}

const timed = (facts: Facts): Option.Option<Timed> => Option.map(facts.timing, (timing) => ({ facts, timing }))

const timeIn = ({ facts, pairs, timing }: TimedOther, id: string): NodeTime | undefined => {
  const twin = twinOf(pairs, facts, id)
  return twin === undefined ? undefined : timing.nodes.get(twin.id)
}

const sourcesOf = ({ byId }: Facts, id: string): ReadonlyArray<string> =>
  Array.map(Array.fromIterable(byId.get(id)?.links.values() ?? []), ([source]) => source)

// -----------------------------------------------------------------------------
// The runs to go by
// -----------------------------------------------------------------------------

// A run that was asked for other outputs had other things to do.
const isForTheSame = ({ run: { outputs } }: Facts, { facts, pairs }: Other): boolean => {
  const theirs = facts.run.outputs
  return outputs === undefined || theirs === undefined
    ? outputs === theirs
    : outputs.length === theirs.length &&
        Array.every(outputs, (id) => Array.contains(theirs, twinOf(pairs, facts, id)?.id ?? id))
}

// Those that worked with the same models, on the same ComfyUI and GPU, and were asked for the same.
const comparable = (runs: Runs, own: Facts): ReadonlyArray<TimedOther> =>
  Array.flatMap(
    othersOf(runs, own, (other) => other.models === own.models && isSameMachine(own, other)),
    (other) =>
      isForTheSame(own, other) ? Option.toArray(Option.map(other.facts.timing, (timing) => ({ ...other, timing }))) : []
  )

// The longest part of a run that enough of the others did too. What counts are its samplers, when it
// has any: a run that had their result from an earlier one had less to do.
const mainPart = ({ facts, timing }: Timed, others: ReadonlyArray<TimedOther>): Option.Option<string> => {
  const isSampler = (id: string): boolean =>
    facts.seeds.has(id) ||
    Array.some(sourcesOf(facts, id), (source) => facts.seeds.has(source) && facts.byId.get(source)?.links.size === 0)
  const ran = Array.fromIterable(timing.nodes)
  const samplers = Array.filter(ran, ([id]) => isSampler(id))
  return Option.map(
    Array.findFirst(
      Array.sortWith(samplers.length > 0 ? samplers : ran, ([, { work }]) => -work, Order.Number),
      ([id]) => Array.countBy(others, (other) => timeIn(other, id) !== undefined) >= fewest
    ),
    ([id]) => id
  )
}

// Of an even number the lower one.
const middleOf = <A>(all: ReadonlyArray<A>, by: (each: A) => number): Option.Option<A> =>
  Array.get(Array.sortWith(all, by, Order.Number), Math.floor((all.length - 1) / 2))

// -----------------------------------------------------------------------------
// What a node took more
// -----------------------------------------------------------------------------

// ComfyUI's own samplers. What those of node packs do in a step is not known, and it can be another
// thing each time: `FaceDetailer` works on the face that it finds.
const isKnownSampler = (classType: string): boolean =>
  /^(?:KSampler|KSamplerAdvanced|SamplerCustom|SamplerCustomAdvanced)$/.test(classType)

// Whether a sampler did more steps for it.
const isMoreSteps = ({ difference, kind }: Found): boolean => {
  if (kind !== "steps" || Predicate.isTagged(difference, "Nodes")) {
    return false
  }
  const [{ input, other, own }] = difference.inputs
  return !isNumber(own) || !isNumber(other) || (input === "start_at_step" ? own < other : own > other)
}

// The nodes that a node gets its settings from: what it reads from, but not past another sampler,
// which has its own.
const settingNodes = ({ facts, timing }: Timed, id: string): ReadonlySet<string> => {
  const found = new Set<string>()
  const open = [id]
  for (let at = open.pop(); at !== undefined; at = open.pop()) {
    const isOther = at !== id && (facts.seeds.has(at) || timing.nodes.get(at)?.steps !== undefined)
    if (!isOther && !found.has(at)) {
      found.add(at)
      open.push(...sourcesOf(facts, at))
    }
  }
  return found
}

/** What of the extra time went where. */
interface Part {
  readonly why: Reason["_tag"]
  readonly extra: number
  readonly time: Told
  readonly because: ReadonlyArray<Found>
}

// What reads from a node of which the other run has no result, down to the first in each branch of which it
// has one. Those did without the node there.
const gatesOf = ({ shape }: Facts, { facts, pairs }: Other, id: string): ReadonlySet<string> => {
  const gates = new Set<string>()
  const open = [id]
  for (let at = open.pop(); at !== undefined; at = open.pop()) {
    for (const { id: reader } of shape.readers.get(at) ?? []) {
      const twin = twinOf(pairs, facts, reader)
      if (!gates.has(reader) && (twin === undefined || !hasResult(facts, twin.id))) {
        open.push(reader)
      }
      gates.add(reader)
    }
  }
  return gates
}

/**
 * For which differences a node was more to do than in the other run, which did
 * without it: only this run has the node, or a `ComfySwitchNode` in the other did not
 * ask for it. None when the other run had its result, or what comes after it, from an
 * earlier one.
 */
const moreFor = (
  own: Facts,
  like: TimedOther,
  found: ReadonlyArray<Found>,
  id: string
): Option.Option<ReadonlyArray<Found>> => {
  const { facts, pairs, timing } = like
  const twin = twinOf(pairs, facts, id)
  if (twin === undefined) {
    const isIn = ({ difference }: Found): boolean =>
      Predicate.isTagged(difference, "Nodes") && Array.some(withTheirHelpers(difference.own), ({ node }) => node === id)
    return Option.some(Array.filter(found, (each) => isIn(each)))
  }
  if (hasResult(facts, twin.id)) {
    return Option.none()
  }
  const gates = gatesOf(own, like, id)
  const because = Array.filter(found, (each) => isAbout(each, gates))
  const hasRun = Array.some(Array.fromIterable(gates), (gate) => timing.nodes.has(twinOf(pairs, facts, gate)?.id ?? ""))
  return hasRun || because.length > 0 ? Option.some(because) : Option.none()
}

/**
 * How long a step of a sampler takes when nothing else uses the GPU. It is known
 * from a run in which it had the same to do for each.
 */
const freeStep = (same: ReadonlyArray<TimedOther>, id: string): Option.Option<number> =>
  middleOf(
    Array.flatMap(same, (other) => Option.toArray(Option.fromUndefinedOr(timeIn(other, id)?.perStep))),
    (perStep) => perStep
  )

const partsOf = (
  own: Timed,
  like: TimedOther,
  same: ReadonlyArray<TimedOther>,
  found: ReadonlyArray<Found>,
  { classType, id }: Node
): ReadonlyArray<Part> => {
  const time = own.timing.nodes.get(id)
  if (time === undefined) {
    return []
  }
  const usual = timeIn(like, id)
  const above = upstream(own.facts.byId, [id])
  const part = (
    why: Reason["_tag"],
    extra: number,
    [ms, usualMs]: readonly [ms: number, usual: number],
    because: ReadonlyArray<Found> = []
  ): Part => ({ why, extra, time: { node: id, classType, ms, usual: usualMs }, because })

  if (usual === undefined) {
    const [why, because] = Option.match(moreFor(own.facts, like, found, id), {
      onNone: () => ["Anew", Array.filter(found, (each) => isAbout(each, above))] as const,
      onSome: (more) => ["More", more] as const
    })
    return [part("Loading", time.loading, [time.loading, 0]), part(why, time.work, [time.work, 0], because)]
  }

  // A sampler that did a single step tells no speed. That it had to load its model shows when the step
  // took several times as long as usual.
  const isLoadingStep =
    !time.isNoted &&
    time.perStep === undefined &&
    time.firstStep !== undefined &&
    usual.firstStep !== undefined &&
    time.firstStep >= 4 * usual.firstStep
  const loading = time.loading + (isLoadingStep ? (time.firstStep ?? 0) - (usual.firstStep ?? 0) : 0)
  const work = time.work + time.loading - loading

  // What can make a step of it longer: what it was set to, and how large a picture it got.
  const near = settingNodes(own, id)
  const sizes = sizing(own.facts, id)
  const settings = Array.filter(found, (each) => isAbout(each, near) || (isAbout(each, above) && canResize(each)))
  // Whatever writes or speaks takes longer for a longer text. ComfyUI's text encoders do not.
  const isLongText = (each: Found): boolean => isOwnText(each, id) && !isOnlyTold(classType)
  const open = Array.filter(settings, (each) => isLongText(each) || mostPerStep(each, sizes) === undefined)
  const slowing = Array.filter(settings, (each) => (mostPerStep(each, sizes) ?? 1) > 1)

  // A node that does not go in steps does one.
  const [steps, usualSteps] = time.steps && usual.steps ? [time.steps, usual.steps] : [1, 1]
  const step = steps === 1 ? work : (time.perStep ?? work / steps)
  const usualStep = usualSteps === 1 ? usual.work : (usual.perStep ?? usual.work / usualSteps)
  const fair = Option.orElse(freeStep(same, id), () =>
    slowing.length + open.length === 0 ? Option.some(usualStep) : Option.none()
  )
  const slowed = Option.getOrElse(
    Option.map(
      Option.filter(fair, (its) => isKnownSampler(classType) && steps > 1 && step >= busyFrom * its),
      (its) => ({ extra: Math.min(work - usual.work, (step - its) * steps), usual: its })
    ),
    () => ({ extra: 0, usual: usualStep })
  )

  const extra = work - usual.work - slowed.extra
  const forSteps = Array.filter(settings, (each) => isMoreSteps(each))
  // A sampler does as many steps as it is told. Another node does one for each tile or frame, so a larger picture gives
  // it more of them. What gives them to a node pack's own sampler is not known: it can be the faces that it finds.
  const isSampler = isKnownSampler(classType) || (own.facts.seeds.has(id) && !/upscale/i.test(classType))
  const growing = forSteps.length > 0 || isSampler ? forSteps : slowing
  const maybe = isKnownSampler(classType) ? open : [...open, ...slowing]
  const stepping = Math.min(extra, Math.max(0, steps - usualSteps) * usualStep)
  const most = Number.multiplyAll(Array.map(slowing, (each) => mostPerStep(each, sizes) ?? 1))
  const stretching =
    slowing.length === 0 ? 0 : Math.min(extra - stepping, (Math.min(step, usualStep * most) - usualStep) * steps)
  const times = [work, usual.work] as const
  return [
    part("Loading", loading - usual.loading, [loading, usual.loading]),
    part("Busy", slowed.extra, [step, slowed.usual]),
    growing.length > 0 ? part("More", stepping, times, growing) : part("Longer", stepping, times, maybe),
    part("More", stretching, times, slowing),
    part("Longer", extra - stepping - stretching, times, open)
  ]
}

// -----------------------------------------------------------------------------
// Why
// -----------------------------------------------------------------------------

// The model files that a node loads: its own, or those of the model that it samples with.
const filesOf = ({ facts, timing }: Timed, id: string): ReadonlyArray<string> => {
  const { byId } = facts
  const from =
    timing.nodes.get(id)?.isLoader === true
      ? [id]
      : upstream(byId, [id], (input) => input === "guider" || stuffOf(input) === "model")
  return Array.flatMap(Array.fromIterable(from), (each) => byId.get(each)?.models ?? [])
}

// The run before this one, when most of the loading went into models that it did not use. ComfyUI keeps
// no more of them than it needs, so that is why they were not there.
const usedOthers = ({ byId }: Runs, own: Timed, parts: ReadonlyArray<Part>): RunId | undefined => {
  const { machine, run } = own.facts
  const isBefore = Order.isLessThan(Order.String)
  const before = Array.findFirst(byId.values(), (other) => {
    // One without a model leaves those of others where they are.
    const isIdle = other.run.workflow !== undefined && modelsOf(other.run).length === 0
    // One that found its prompt finished says nothing of when that ran.
    const hasRun = other.run.running !== undefined && !(isLate(other) && other.run.queued === undefined)
    return isBefore(other.run.id, run.id) && other.machine === machine && hasRun && !isIdle
  })
  return Option.getOrUndefined(
    Option.flatMap(before, ({ counted, run: other }) => {
      const had = modelsOf(other)
      const isKnown =
        Predicate.isTagged(other.outcome, "Succeeded") &&
        other.workflow !== undefined &&
        other.server?.bootId !== undefined &&
        other.server.bootId === run.server?.bootId
      const others = Array.filter(parts, ({ time }) =>
        Array.some(filesOf(own, time.node), (file) => !Array.contains(had, file))
      )
      return isKnown && extraOf(others) * 2 > extraOf(parts) ? Option.some(counted) : Option.none()
    })
  )
}

const extraOf = (parts: ReadonlyArray<Part>): number => Number.sumAll(Array.map(parts, ({ extra }) => extra))

// Each once, the one that took the most first.
const nodesOf = (parts: Array.NonEmptyReadonlyArray<Part>): Array.NonEmptyReadonlyArray<Told> =>
  Array.dedupeWith(
    Array.map(
      Array.sortWith(parts, ({ extra }) => -extra, Order.Number),
      ({ time }) => time
    ),
    (one, two) => one.node === two.node
  )

const reasonsOf = (
  runs: Runs,
  own: Timed,
  like: TimedOther,
  same: ReadonlyArray<TimedOther>
): ReadonlyArray<Reason> => {
  const found = differencesOf(own.facts, like.facts, like.pairs)
  const parts = Array.flatMap(own.facts.nodes, (node) => partsOf(own, like, same, found, node))
  const least = (own.timing.ms - like.timing.ms) * smallestPart

  // In the order in which they were found, each once.
  const becauseOf = (some: ReadonlyArray<Part>): ReadonlyArray<Difference> =>
    Array.map(
      Array.filter(found, (each) => Array.some(some, ({ because }) => because.includes(each))),
      ({ difference }) => difference
    )
  const reason = (why: Reason["_tag"], some: Array.NonEmptyReadonlyArray<Part>): Reason => {
    if (why === "Loading") {
      return {
        _tag: "Loading",
        ms: Number.sumAll(Array.map(some, ({ time }) => time.ms)),
        usual: Number.sumAll(Array.map(some, ({ time }) => time.usual)),
        after: usedOthers(runs, own, some)
      }
    }
    const [nodes, because] = [nodesOf(some), becauseOf(some)]
    return why === "Anew"
      ? { _tag: "Anew", nodes, because }
      : why === "Busy"
        ? { _tag: "Busy", nodes }
        : why === "More" && Array.isReadonlyArrayNonEmpty(because)
          ? { _tag: "More", nodes, because }
          : { _tag: "Longer", nodes, maybe: because }
  }

  const partsFor = (why: Reason["_tag"]): ReadonlyArray<Part> =>
    Array.filter(parts, (each) => each.why === why && (why === "Loading" || each.extra >= least))
  const shares = [
    ...Array.map(["Loading", "Anew", "More", "Busy"] as const, (why) => ({ why, some: partsFor(why) })),
    // What may be why one node took longer says nothing of another one.
    ...Array.map(Record.values(Array.groupBy(partsFor("Longer"), ({ time }) => time.node)), (some) => ({
      why: "Longer" as const,
      some
    }))
  ]
  return Array.flatMap(
    Array.sortWith(shares, ({ some }) => -extraOf(some), Order.Number),
    ({ some, why }): ReadonlyArray<Reason> => {
      const [first, ...others] = some
      return first === undefined || extraOf(some) < least ? [] : [reason(why, [first, ...others])]
    }
  )
}

/** Why a run took so long. None when it did not, or when too few others tell what is usual. */
export const slownessOf = (runs: Runs, facts: Facts): Option.Option<Slow> =>
  Option.gen(function* () {
    const own = yield* isGood(facts) ? timed(facts) : Option.none()
    const { ms } = own.timing
    const all = comparable(runs, facts)
    const main = yield* mainPart(own, all)
    const others = Array.filter(all, (other) => timeIn(other, main) !== undefined)
    const same = Array.filter(others, (other) => other.facts.work === facts.work)
    const like = yield* middleOf(same.length < fewest ? others : same, ({ timing }) => timing.ms)
    const usual = like.timing.ms
    if (ms < usual * slowFrom.times || ms - usual < slowFrom.moreMs) {
      return yield* Option.none()
    }
    return {
      run: facts.run.id,
      like: like.facts.run.id,
      ms,
      usual,
      reasons: reasonsOf(runs, own, like, same)
    }
  })
