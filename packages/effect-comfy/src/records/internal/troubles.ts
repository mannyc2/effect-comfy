/**
 * Why a run went wrong, going by the ones that worked, and what would make it
 * work.
 *
 * A run that worked says something about one that failed when it ran on the same
 * ComfyUI and GPU, and got past the node that the other failed in. What it did
 * differently up to that node can be the reason, as far as a setting of its kind
 * can be: a prompt takes no memory, and neither does a picture that is smaller.
 */
import { Array, DateTime, Option, Order, Predicate, Record, Result, String } from "effect"
import { isLink } from "../../internal/apiGraph.ts"
import type { Difference, Fix, Patch, Trouble, Why } from "../RunHistory.ts"
import { isHidden, Outcome, type Problem, type RunId } from "../RunRecord.ts"
import {
  type Asked,
  differencesOf,
  distanceOf,
  type Found,
  isRead,
  isSameSeed,
  patchOf,
  settingOf,
  touches,
  withTheirHelpers
} from "./comparing.ts"
import { isAdded, isOwnText, type Say } from "./costs.ts"
import { type Facts, hasResult, isCounted, isGood, type Runs, upstream } from "./facts.ts"
import { isOnlyTold } from "./inputs.ts"
import { canTakeMemory, keepsMore, placeOf } from "./memory.ts"
import { isSameMachine, type Other, othersOf, pairedWith, twinOf } from "./pairing.ts"
import { resultsIn, wasCutShort } from "./results.ts"
import { addressOf, type End, foundNone, isSameStart } from "./sent.ts"
import { textOf } from "./values.ts"

type Read = Omit<Trouble, "run">

/** What to offer, and the run that keeps something else from being offered. */
type Offer = Pick<Trouble, "fixes" | "open">

// An id begins with when its run started.
const isLater = Order.isGreaterThan(Order.String)
type Ended<Tag extends Outcome["_tag"]> = Extract<Outcome, { readonly _tag: Tag }>

// -----------------------------------------------------------------------------
// The runs that worked
// -----------------------------------------------------------------------------

const says: Record<Found["kind"], readonly [ofBlack: Say, ofErrors: Say]> = {
  amount: ["yes", "yes"],
  guidance: ["yes", "no"],
  look: ["yes", "no"],
  lora: ["yes", "maybe"],
  missing: ["maybe", "maybe"],
  model: ["yes", "yes"],
  name: ["no", "maybe"],
  nodes: ["yes", "yes"],
  other: ["maybe", "maybe"],
  portion: ["maybe", "maybe"],
  sampler: ["yes", "maybe"],
  scheduler: ["yes", "maybe"],
  steps: ["yes", "maybe"],
  strength: ["yes", "no"],
  words: ["no", "no"]
}

// Whether a picture can have come out black for a difference. A node that nothing reads from only shows or
// saves what others made. Several in a row can have made a picture of their own, and it may be the black one.
const canBlacken = (found: Found): Say =>
  isRead(found)
    ? says[found.kind][0]
    : Predicate.isTagged(found.difference, "Nodes") && found.difference.own.length > 1
      ? "maybe"
      : "no"

// Whether a node can have raised an error for a difference. With no strength at all, what is applied
// with it is not even looked at.
const canFail = (found: Found): Say => (found.kind === "strength" && isAdded(found) ? "maybe" : says[found.kind][1])

const isAmount = ({ kind }: Found): boolean => kind === "amount" || kind === "portion"

/** A run that worked, and what it says of one that did not. */
interface Evidence {
  readonly facts: Facts
  readonly isSameSeed: boolean
  /** What differs in the part of the workflow that counts. */
  readonly found: ReadonlyArray<Found>
  /** What of that can be the reason. */
  readonly suspects: ReadonlyArray<Found>
}

/** Whether another run got past these nodes, or did without them. */
const gotPast = ({ facts, pairs }: Other, nodes: ReadonlyArray<string>): boolean =>
  Array.every(nodes, (id) => {
    const twin = twinOf(pairs, facts, id)
    return twin === undefined || hasResult(facts, twin.id)
  })

/**
 * Whether another run made these outputs too: it was asked for them, and has them or what they were given. ComfyUI can
 * have one in its cache that nobody asked for that time.
 */
const madeToo = ({ facts, pairs }: Other, ends: ReadonlyArray<string>): boolean => {
  const { outputs } = facts.run
  return Array.every(ends, (id) => {
    const twin = twinOf(pairs, facts, id)
    return (
      twin === undefined ||
      ((outputs === undefined || Array.contains(outputs, twin.id)) &&
        (hasResult(facts, twin.id) || Array.every([...twin.links.values()], ([source]) => hasResult(facts, source))))
    )
  })
}

/** Those of the other runs that say something. The one that says the most comes first. */
const evidenceOf = (
  runs: Runs,
  own: Facts,
  isMeant: (other: Other) => boolean,
  { sayOf, ...asked }: Asked & { readonly sayOf: (found: Found) => Say }
): ReadonlyArray<Evidence> => {
  const others = Array.filter(
    othersOf(runs, own, (other) => isSameMachine(own, other)),
    (other) => isMeant(other)
  )
  const evidence = Array.map(others, ({ facts, pairs }): Evidence => {
    const found = differencesOf(own, facts, pairs, asked)
    const suspects = Array.filter(found, (each) => sayOf(each) !== "no")
    return { facts, isSameSeed: isSameSeed(own, facts, pairs), found, suspects }
  })
  // Of those that say as much, the newest stays first.
  return Array.sortWith(
    evidence,
    (each) => [each.suspects.length, distanceOf(each.suspects), each.found.length, each.isSameSeed ? 0 : 1] as const,
    Order.Tuple([Order.Number, Order.Number, Order.Number, Order.Number])
  )
}

const toDifferences = (found: ReadonlyArray<Found>): ReadonlyArray<Difference> =>
  Array.map(found, ({ difference }) => difference)

const notSettings = ({ facts, found, isSameSeed: isSame }: Evidence): Why => ({
  _tag: "NotSettings",
  like: facts.run.id,
  isSameSeed: isSame,
  differences: toDifferences(found)
})

const isNotSettings = (why: Why): boolean => Predicate.isTagged(why, "NotSettings")

// Whether what is suspected worked in one of the others, together with something else.
const hasWorked = (evidence: ReadonlyArray<Evidence>, suspect: Found): boolean =>
  Array.some(
    evidence,
    ({ found }) =>
      !Array.some(found, (each) => settingOf(each) === settingOf(suspect) && !(isAmount(suspect) && each.ratio <= 1))
  )

/**
 * Whether it is one thing. Of several nodes that only this run has, one can't tell
 * which of them it is, unless it is the one that failed.
 */
const isOne = ({ difference }: Found, failed: string | undefined): boolean => {
  if (Predicate.isTagged(difference, "Inputs")) {
    return true
  }
  const { other, own } = difference
  const [first, ...others] = own
  return (
    Array.some(withTheirHelpers(own), ({ node }) => node === failed) ||
    (first !== undefined && others.length === 0 && (other.length === 0 || first.helpers.length === 0))
  )
}

const whyOf = (
  { machine }: Facts,
  evidence: ReadonlyArray<Evidence>,
  isDoubtful: (first: Evidence) => boolean,
  sayOf: (found: Found) => Say,
  failed: string | undefined
): Why => {
  const [first] = evidence
  if (first === undefined) {
    return machine === undefined ? { _tag: "Unknown", isGpuUnknown: true } : { _tag: "Unknown" }
  }
  const { facts, found, suspects } = first
  const [suspect, ...others] = suspects
  if (suspect === undefined) {
    return notSettings(first)
  }
  // Where the run asked for more of one thing and less of another, it depends on both.
  const less = Array.filter(found, (each) => isAmount(each) && each.ratio < 1 && !Array.contains(suspects, each))
  const isSure =
    others.length === 0 &&
    less.length === 0 &&
    sayOf(suspect) === "yes" &&
    isOne(suspect, failed) &&
    !hasWorked(evidence, suspect) &&
    !isDoubtful(first)
  return isSure
    ? { _tag: "Setting", like: facts.run.id, differences: [suspect.difference] }
    : {
        _tag: "Unclear",
        like: facts.run.id,
        differences: [suspect.difference, ...toDifferences(others), ...toDifferences(less)]
      }
}

// -----------------------------------------------------------------------------
// What would make it work
// -----------------------------------------------------------------------------

/** A fix that changes the workflow. Whether a run was made so already is not known yet. */
type Idea =
  | Omit<Extract<Fix, { readonly _tag: "Change" }>, "done">
  | Omit<Extract<Fix, { readonly _tag: "LeaveOut" }>, "done">

// The model that another run had comes with the option that kept less of it there, or it can take more than it did.
const comesWith = (suspects: ReadonlyArray<Found>, found: Found): boolean =>
  keepsMore(found) &&
  Array.some(
    suspects,
    ({ about, kind }) => kind === "model" && Array.some(about, (id) => Array.contains(found.about, id))
  )

const changeTo = (own: Facts, { facts, found, suspects }: Evidence): Option.Option<Idea> => {
  const changed = Array.filter(found, (each) => Array.contains(suspects, each) || comesWith(suspects, each))
  const changes = toDifferences(changed)
  return Array.isReadonlyArrayNonEmpty(changes)
    ? Option.map(patchOf(own, changed), (patch) => ({
        _tag: "Change",
        changes,
        patch,
        because: facts.run.id
      }))
    : Option.none()
}

// More settings than this at once are another run, not a fix.
const mostChanges = 3
const mostFixes = 3

/**
 * What the runs changed that needed the fewest changes. Of those that changed the same settings, the one that did the
 * least. Not what was tried already, and didn't help.
 */
const changesOf = (
  own: Facts,
  evidence: ReadonlyArray<Evidence>,
  isInVain: (each: Evidence) => boolean
): ReadonlyArray<Idea> => {
  const fewest = Option.match(
    Array.findFirst(evidence, (each) => !isInVain(each)),
    { onNone: () => 0, onSome: ({ suspects }) => suspects.length }
  )
  const bySettings = new Map<string, Idea>()
  for (const each of fewest > mostChanges ? [] : evidence) {
    if (each.suspects.length > fewest || bySettings.size === mostFixes) {
      break
    }
    const settings = Array.join(
      Array.map(each.suspects, (suspect) => settingOf(suspect)),
      "\n"
    )
    const fix = bySettings.has(settings) || isInVain(each) ? Option.none() : changeTo(own, each)
    if (Option.isSome(fix)) {
      bySettings.set(settings, fix.value)
    }
  }
  return Array.fromIterable(bySettings.values())
}

// Whether pictures go through an input. ComfyUI's own nodes and the well-known custom ones call them so.
const isPicture = (input: string): boolean => /^(?:frames|images?|pixels)$/.test(input)

/**
 * Leaves out a node that only works on a picture which the run had made before: what
 * saves or shows its picture gets that one. None when anything else works with it,
 * since that may count on what the node did: a size, or for a video as many frames
 * as its rate is meant for. And none when the picture was only loaded, or is given
 * as it is already.
 */
const without = (runs: Runs, own: Facts, id: string): Option.Option<Idea> =>
  Option.gen(function* () {
    const { byId, seeds, shape } = own
    const node = yield* Option.fromUndefinedOr(byId.get(id))
    const [picture, ...others] = Array.filter(Array.fromIterable(node.links), ([input]) => isPicture(input))
    const readers = shape.readers.get(id) ?? []
    if (picture === undefined || others.length > 0 || readers.length === 0) {
      return yield* Option.none()
    }
    const [, [source, slot]] = picture
    const isUpscaler = /upscale/i.test(node.classType)
    const hasRate = (reader: string): boolean =>
      Array.some(Array.fromIterable(byId.get(reader)?.inputs.keys() ?? []), (input) =>
        /^(?:fps|frame_rate)$/.test(input)
      )
    const isPossible =
      hasResult(own, source) &&
      Array.some(Array.fromIterable(upstream(byId, [source])), (each) => seeds.has(each)) &&
      Array.every(
        readers,
        (each) =>
          each.slot === 0 &&
          isPicture(each.input) &&
          !shape.readers.has(each.id) &&
          (isUpscaler || !hasRate(each.id)) &&
          !isHidden(each.id)
      ) &&
      !Array.some(shape.readers.get(source) ?? [], (each) => each.slot === slot && !shape.readers.has(each.id)) &&
      !isHidden(source)
    if (!isPossible) {
      return yield* Option.none()
    }
    const patch: Patch = Record.map(
      Array.groupBy(readers, (reader) => reader.id),
      (same) => ({
        inputs: Record.fromEntries(Array.map(same, ({ input }) => [input, [source, slot] as const] as const))
      })
    )
    const left = runs.patched(own, patch)
    const helpers = Array.flatMap(own.nodes, (each) =>
      each.id === id || left.byId.has(each.id) ? [] : [{ node: each.id, classType: each.classType }]
    )
    return {
      _tag: "LeaveOut",
      nodes: [{ node: id, classType: node.classType, helpers }],
      patch
    } as const
  })

// -----------------------------------------------------------------------------
// Whether another run did it already, or may still
// -----------------------------------------------------------------------------

const newestOf = (runs: Runs, own: Facts, isIt: (other: Facts) => boolean): RunId | undefined =>
  Option.getOrUndefined(
    Option.map(
      Array.findFirst(runs.byId.values(), (other) => other.run.id !== own.run.id && isIt(other)),
      ({ run }) => run.id
    )
  )

// The newest in which all of it ran, also when that one failed in something else later on. One that had some of it from
// the cache comes after those, since ComfyUI didn't save it again, and so does one that came too late to see it.
const doneBy = (runs: Runs, wanted: Facts): RunId | undefined => {
  const { hasMade } = resultsIn(runs)
  const by = (isCacheEnough: boolean) =>
    newestOf(
      runs,
      wanted,
      (other) =>
        (isGood(other) || (!isCacheEnough && wasCutShort(other) && !other.isBlack)) &&
        isCounted(other) &&
        hasMade(wanted, other, isCacheEnough)
    )
  return by(false) ?? by(true)
}

/**
 * Whether the same picture was tried with what another run did differently, and went wrong in the same way each time.
 * One with another seed says little: a GPU that something else uses can lack the memory for any size.
 */
const triedInVain = (runs: Runs, own: Facts, asked: Asked, isAlike: (other: Facts) => boolean) => {
  const isMeant = (other: Facts): boolean => isAlike(other) && isSameMachine(own, other)
  const isAny = pairedWith(runs, own, (other) => isMeant(other)).length > 0
  return (each: Evidence): boolean =>
    isAny &&
    Option.exists(changeTo(own, each), ({ patch }) => {
      const wanted = runs.patched(own, patch)
      const isTried = Array.some(
        pairedWith(runs, wanted, (other) => isMeant(other)),
        ({ facts, pairs }) =>
          isSameSeed(wanted, facts, pairs) && differencesOf(wanted, facts, pairs, asked).length === 0
      )
      return isTried && doneBy(runs, wanted) === undefined
    })
}

/**
 * Whether it is a server between here and ComfyUI that answered so. It does once it
 * has waited too long, or was hung up on, and may have passed the workflow on before.
 */
export const isFromBetween = (status: number): boolean =>
  status === 502 || status === 504 || (status >= 520 && status <= 524)

// The record asks ComfyUI what it is when the run starts. One that answered was there, and may have got the workflow
// just before it was gone, or before someone stopped the run. So may the ComfyUI behind a host that answered, and one
// that nobody asked.
const mayHaveGot = ({ run: { server = {} } }: Facts): boolean => server.answered !== false

/** What became of the prompt of a run that broke off, going by its own record. */
const leftBy = (each: Facts, { error, status = 0 }: Ended<"Broken">): "Dropped" | "Lost" | "NotQueued" => {
  const { queued, running } = each.run
  const hasBegun = running !== undefined
  // An answer that could not be read may have said that it was queued.
  const isQueued =
    hasBegun ||
    queued !== undefined ||
    (error === "ComfyUnreachable" && mayHaveGot(each)) ||
    error === "InvalidAnswer" ||
    isFromBetween(status)
  // ComfyUI has it neither in its queue nor in its history. Only one that waits can be taken out.
  return error === "PromptNotFound" && !hasBegun ? "Dropped" : isQueued ? "Lost" : "NotQueued"
}

const endsOf = ({ ends }: Runs, { run: { promptId } }: Facts): ReadonlyArray<End> =>
  promptId === undefined ? [] : (ends.get(promptId) ?? [])

// How some run saw the prompt end after this one had last heard of it. Since an earlier end it may have been sent again,
// and a run can hear late of one. So unless both surely followed the same prompt, only a run counts that asked for it
// after this one had given up.
const endsSince = (runs: Runs, own: Facts): ReadonlyArray<End> => {
  const { ended, lastEvent = ended, queued, startedAt } = own.run
  const isSame = ({ sender }: End): boolean => sender === own.sender && queued !== undefined
  return lastEvent === undefined
    ? []
    : Array.filter(
        endsOf(runs, own),
        (end) => (isSame(end) ? end.at : end.from) > DateTime.toEpochMillis(startedAt) + lastEvent
      )
}

/**
 * Whether ComfyUI has the prompt of a run, or may have it, and nobody knows how it ended. It may still go on.
 * Stopping a run takes its prompt off ComfyUI, but not one that it had only found there, nor when ComfyUI can't be
 * told, and the record doesn't say whether it was.
 */
const isOpen = (runs: Runs, each: Facts): boolean => {
  const { outcome, promptId } = each.run
  // ComfyUI answered with the id, or the program chose it, and may have queued the prompt under it before.
  const isKnown = promptId !== undefined
  const mayBeThere =
    outcome === undefined ||
    (Predicate.isTagged(outcome, "Stopped") && (isKnown || mayHaveGot(each))) ||
    (Predicate.isTagged(outcome, "Broken") && (isKnown || leftBy(each, outcome) !== "NotQueued"))
  // Once a prompt was sent again, the one before it is over. It was not made, unless ComfyUI was started again in
  // between, and so forgot it.
  const isSettled = Array.some(
    endsSince(runs, each),
    ({ bootId, sender }) => sender === each.sender || isSameStart(bootId, each.run.server?.bootId)
  )
  return mayBeThere && !isSettled && !foundNone(each.run)
}

const isUnknown = ({ run }: Facts): boolean => run.workflow === undefined

// The newest other run that may have made the same, or may still. One that worked may have too, when its record doesn't
// show all that it gave, and so may one that failed only in something else.
const madeBy = (runs: Runs, wanted: Facts, isGone: (other: Facts) => boolean = isGood): RunId | undefined => {
  const { mayGive, mayHaveMade } = resultsIn(runs)
  return newestOf(
    runs,
    wanted,
    (other) => ((isGone(other) || isOpen(runs, other)) && mayGive(wanted, other)) || mayHaveMade(wanted, other)
  )
}

// Whoever asked for the same after another run had made it wanted it anyway, and one from later is that other try. A run
// that only found its prompt may have come long after that had failed, so for that one any other counts. And so does one
// for all, of which nobody knows what it made.
const madeSince = (runs: Runs, own: Facts): RunId | undefined =>
  madeBy(runs, own, (other) => isGood(other) && (own.isFound || isLater(other.run.id, own.run.id) || isUnknown(other)))

/**
 * The same once more. When it may be there already, or another run may have made it or may still, only if one surely
 * did. None when nobody knows what it was, since then neither is it known who else made that.
 */
const again = (runs: Runs, own: Facts, open: RunId | undefined, mayBeThere = false): Offer => {
  const done = doneBy(runs, own)
  const isHeld = done === undefined && (mayBeThere || open !== undefined)
  return own.run.workflow === undefined || isHeld
    ? { fixes: [], open }
    : { fixes: [{ _tag: "Again", patch: {}, done }] }
}

/**
 * What to offer of these, each with the run that did it already. None that another run may have done, or may be
 * doing: it would be done twice.
 */
const offered = (runs: Runs, own: Facts, ideas: ReadonlyArray<Idea>): Offer => {
  const [fixes, [open]] = Array.partition(ideas, (idea): Result.Result<Fix, RunId> => {
    const wanted = runs.patched(own, idea.patch)
    const done = doneBy(runs, wanted)
    const by = done === undefined ? madeBy(runs, wanted) : undefined
    return by === undefined ? Result.succeed({ ...idea, done }) : Result.fail(by)
  })
  return { fixes, open }
}

// -----------------------------------------------------------------------------
// Each way to go wrong
// -----------------------------------------------------------------------------

// The outputs that a run was asked for, or else those that it has. The black one can be from the cache.
const endsIn = (own: Facts): ReadonlyArray<string> => {
  const { byId, run, shape } = own
  return run.outputs === undefined
    ? Array.filter([...byId.keys()], (id) => !shape.readers.has(id) && hasResult(own, id))
    : Array.filter(run.outputs, (id) => byId.has(id))
}

const black = (runs: Runs, own: Facts): Read => {
  // What the run wasn't asked for, it didn't make. So only what leads to its pictures can be the reason, and only a run
  // that made them too says something.
  const ends = endsIn(own)
  const asked: Asked = ends.length === 0 ? {} : { among: upstream(own.byId, ends) }
  const evidence = evidenceOf(runs, own, (other) => madeToo(other, ends), {
    ...asked,
    sayOf: (each) => canBlacken(each)
  })
  const isInVain = triedInVain(runs, own, asked, ({ isBlack }) => isBlack)
  // When only one run worked, and with another seed, it can just as well have been the seed.
  const isAlone = (first: Evidence): boolean => evidence.length === 1 && !first.isSameSeed
  const why = whyOf(
    own,
    evidence,
    (first) => isAlone(first) || isInVain(first),
    (each) => canBlacken(each),
    undefined
  )
  // The same workflow with the same seed gives the same picture, unless something went wrong that time.
  const isChance = Array.some(evidence, ({ found, isSameSeed: isSame }) => found.length === 0 && isSame)
  return {
    what: { _tag: "Black" },
    why,
    ...(isNotSettings(why)
      ? isChance
        ? again(runs, own, madeSince(runs, own))
        : { fixes: [] }
      : offered(runs, own, changesOf(own, evidence, isInVain)))
  }
}

// What no setting has a say in.
const surroundingsOf = ({ exceptionType = "", message }: Ended<"Failed">): Option.Option<Why> =>
  /No space left on device/.test(message)
    ? Option.some({ _tag: "Surroundings", what: "disk" })
    : /Connect|Timeout|TimedOut|URLError|SSLError|gaierror/.test(exceptionType)
      ? Option.some({ _tag: "Surroundings", what: "network" })
      : String.endsWith(exceptionType, "PermissionError")
        ? Option.some({ _tag: "Surroundings", what: "access" })
        : Option.none()

const failed = (runs: Runs, own: Facts, outcome: Ended<"Failed">): Read => {
  const { classType, exceptionType, message, node, outOfMemory } = outcome
  const at = node !== undefined && own.byId.has(node) ? node : undefined
  const asked: Asked = at === undefined ? {} : { among: upstream(own.byId, [at]), namesOf: new Set([at]) }
  const place = placeOf(own, at)
  // A node can stumble over a text, and a language model needs more memory for a longer one.
  const isEncoder = outOfMemory && isOnlyTold(classType ?? "")
  const sayOf = (found: Found): Say =>
    isOwnText(found, at) && !isEncoder ? "maybe" : outOfMemory ? canTakeMemory(found, place) : canFail(found)
  const evidence = evidenceOf(runs, own, (other) => gotPast(other, at === undefined ? [] : [at]), { ...asked, sayOf })
  const isInVain = triedInVain(
    runs,
    own,
    { namesOf: asked.namesOf },
    ({ run }) => Outcome.guards.Failed(run.outcome) && run.outcome.exceptionType === exceptionType
  )
  const why = Option.getOrElse(surroundingsOf(outcome), () => whyOf(own, evidence, isInVain, (each) => sayOf(each), at))
  const leftOut = outOfMemory && at !== undefined ? Option.toArray(without(runs, own, at)) : []
  const isLeftOut = ({ patch }: Idea): boolean => Array.some(leftOut, (each) => textOf(each.patch) === textOf(patch))
  const isAgain = isNotSettings(why) || Predicate.isTagged(why, "Surroundings")
  const changes = isAgain ? [] : Array.filter(changesOf(own, evidence, isInVain), (each) => !isLeftOut(each))
  const same = isAgain ? again(runs, own, madeSince(runs, own)) : { fixes: [] }
  const other = offered(runs, own, [...leftOut, ...changes])
  return {
    what: outOfMemory
      ? { _tag: "OutOfMemory", node, classType }
      : { _tag: "Failed", node, classType, exceptionType, message },
    why,
    fixes: [...same.fixes, ...other.fixes],
    open: same.open ?? other.open
  }
}

// ComfyUI looks at the class of every node before anything else, also of one that nothing reads from.
export const lacksClass: ReadonlyArray<string> = ["UnknownNodeClass", "missing_node_type"]

// What is wrong with a node that only holds a value is wrong with the inputs that it feeds.
const spread = (own: Facts, problem: Problem): ReadonlyArray<Problem> => {
  const holder = problem.node === undefined ? undefined : own.holders.get(problem.node)
  return holder === undefined || holder.feeds.length === 0
    ? [problem]
    : Array.map(holder.feeds, ({ input, node }) => ({
        ...problem,
        node,
        classType: own.byId.get(node)?.classType,
        input
      }))
}

const refused = (runs: Runs, own: Facts, { error, ...outcome }: Ended<"Refused">): Read => {
  const problems = Array.flatMap(outcome.problems, (each) => spread(own, each))
  const isNamed = ({ difference }: Found): boolean => Array.some(problems, (problem) => touches(difference, problem))
  const seedOf = ({ input, node }: Problem) =>
    node === undefined || input === undefined ? undefined : own.seeds.get(node)?.get(input)
  const valueOf = (problem: Problem) => {
    const { input, node } = problem
    const value =
      node === undefined || input === undefined ? undefined : (own.byId.get(node)?.inputs.get(input) ?? seedOf(problem))
    return isLink(value) ? undefined : value
  }
  const nodes = Array.flatMap(problems, ({ node }) => (node === undefined ? [] : [node]))
  // What is not known of a seed is whether another one was refused.
  const isKnown = nodes.length > 0 && !Array.some(problems, (each) => seedOf(each) !== undefined)
  const asked = { namesOf: new Set(nodes) }
  const evidence = isKnown
    ? evidenceOf(runs, own, (other) => gotPast(other, nodes), {
        ...asked,
        sayOf: (each) => (isNamed(each) ? "yes" : "no")
      })
    : []
  const isInVain = triedInVain(runs, own, asked, (other) => Outcome.guards.Refused(other.run.outcome))
  const isWhole = ({ suspects }: Evidence): boolean =>
    Array.every(problems, (problem) => Array.some(suspects, ({ difference }) => touches(difference, problem)))
  const isFixable = !Array.some(problems, ({ code }) => Array.contains(lacksClass, code))
  return {
    what: {
      _tag: "Refused",
      error,
      problems: Array.map(problems, (problem) => ({ ...problem, value: valueOf(problem) }))
    },
    why: Option.match(Array.head(evidence), {
      onNone: (): Why => ({ _tag: "Unknown" }),
      onSome: (first) => {
        const differences = toDifferences(first.suspects)
        // Which settings it is, ComfyUI said itself.
        return Array.isReadonlyArrayNonEmpty(differences)
          ? { _tag: isWhole(first) ? "Setting" : "Unclear", like: first.facts.run.id, differences }
          : notSettings(first)
      }
    }),
    ...offered(
      runs,
      own,
      isFixable
        ? Array.take(
            Array.getSomes(
              Array.map(
                Array.filter(evidence, (each) => isWhole(each) && !isInVain(each)),
                (each) => changeTo(own, each)
              )
            ),
            1
          )
        : []
    )
  }
}

const cutOff = (runs: Runs, own: Facts, broken: Ended<"Broken">): Read => {
  const { error, status } = broken
  const left = leftBy(own, broken)
  if (left !== "NotQueued") {
    // It may still run, or have finished while nobody looked.
    return {
      what: left === "Dropped" ? { _tag: "Dropped" } : { _tag: "Lost", error, status },
      why: { _tag: "Unknown" },
      ...again(runs, own, undefined, true)
    }
  }
  const open = madeSince(runs, own)
  const mayBeThere = own.run.promptId !== undefined
  // Whoever is not let in, or gives a file that is not there, gets the same answer the next time.
  const isPassing =
    error === "ComfyUnreachable" || (status !== undefined && (status >= 500 || status === 408 || status === 429))
  return {
    what: { _tag: "NotQueued", error, status, mayBeThere },
    why: { _tag: "Unknown" },
    ...(isPassing ? again(runs, own, open, mayBeThere) : { fixes: [], open })
  }
}

// Whether a run that didn't see its prompt end can leave that to another one, which did. What ended at another address
// can be another prompt of the same id, and then the one of this run may still go on.
const isToldByAnother = (runs: Runs, own: Facts): boolean =>
  foundNone(own.run)
    ? endsOf(runs, own).length > 0
    : Array.some(
        endsSince(runs, own),
        ({ address, bootId, sender }) =>
          sender === own.sender || address === addressOf(own.run) || isSameStart(bootId, own.run.server?.bootId)
      )

/** What went wrong with a run. None when nothing did, as far as it is known. */
export const troubleOf = (runs: Runs, own: Facts): Option.Option<Trouble> =>
  Option.map(
    Option.flatMap(Option.fromUndefinedOr(own.run.outcome), (outcome) =>
      Outcome.match(outcome, {
        Succeeded: () => (own.isBlack ? Option.some(black(runs, own)) : Option.none()),
        Failed: (each) => Option.some(failed(runs, own, each)),
        Refused: (each) => Option.some(refused(runs, own, each)),
        Broken: (each) => (isToldByAnother(runs, own) ? Option.none() : Option.some(cutOff(runs, own, each))),
        Interrupted: () => Option.none(),
        Stopped: () => Option.none()
      })
    ),
    (read) => ({ run: own.run.id, ...read })
  )
