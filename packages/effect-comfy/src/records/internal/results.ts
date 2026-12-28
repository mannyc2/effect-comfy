/**
 * Which runs were to give the same, and which of them gave it.
 *
 * What has been made, or may still be on its way, must not be offered to be made again. So this takes no guess at
 * which node of one run is which of the other: it goes by all that leads to a result, with its seeds.
 */
import { Array, Function, Order, Record } from "effect"
import { isLink } from "../../internal/apiGraph.ts"
import { Outcome } from "../RunRecord.ts"
import { type Facts, isGood, missedEnd, type Node, type Runs, upstream } from "./facts.ts"
import { withoutMarks } from "./hiding.ts"
import { isSwitchedOff, rowless } from "./inputs.ts"
import { isLate } from "./sent.ts"
import { inTurn, numbering, type Shape } from "./shapes.ts"
import { type Json, valueText } from "./values.ts"

// The nodes of which a run has the result: they ran, or came from the cache.
const hadBy = ({ run }: Facts): ReadonlySet<string> => new Set([...Record.keys(run.nodes), ...run.cached])

/**
 * Whether a record has all that its run did. One that found its prompt may have come late, and lost contact can cost
 * another a part, which shows in a node that ran without a result of what it reads from.
 */
const isWhole = (facts: Facts, had: ReadonlySet<string>): boolean =>
  !isLate(facts) &&
  !missedEnd(facts) &&
  had.size > 0 &&
  Array.every(Record.keys(facts.run.nodes), (id) =>
    Array.every(Array.fromIterable(facts.byId.get(id)?.links.values() ?? []), ([source]) => had.has(source))
  )

const isCut = Outcome.isAnyOf(["Failed", "Interrupted"])

/** Whether a run failed or was interrupted. It can have made a part of what it was asked for by then. */
export const wasCutShort = ({ run: { outcome } }: Facts): boolean => outcome !== undefined && isCut(outcome)

// The node in which it was. None when that isn't in the workflow: a node can make others while it runs.
const cutShortIn = ({ byId, run: { outcome } }: Facts): string | undefined => {
  const node = outcome !== undefined && isCut(outcome) ? outcome.node : undefined
  return node !== undefined && byId.has(node) ? node : undefined
}

/** The nodes that ran to their end. The one that a run was cut short in gave nothing. */
const finishedIn = (facts: Facts): ReadonlyArray<string> => {
  const ran = Record.keys(facts.run.nodes)
  const last = cutShortIn(facts)
  return !wasCutShort(facts) ? ran : last === undefined ? [] : Array.filter(ran, (id) => id !== last)
}

/** These nodes, and all that needs one of them. */
const needing = ({ readers }: Shape, ids: ReadonlyArray<string>): ReadonlySet<string> => {
  const found = new Set<string>()
  const open = [...ids]
  for (let id = open.pop(); id !== undefined; id = open.pop()) {
    if (!found.has(id)) {
      found.add(id)
      open.push(...Array.map(readers.get(id) ?? [], (reader) => reader.id))
    }
  }
  return found
}

/**
 * Whether a class is called as the output nodes of ComfyUI and of the well-known node packs are. ComfyUI has others
 * too, and `ModelMergeMochiPreview` is none.
 */
export const isNamedOutput = (classType: string): boolean =>
  /^(?:save|(?:mask)?preview|show|display)|(?:saver?|viewer)$|^(?:image comparer \(rgthree\)|vhs_videocombine)$/i.test(
    classType
  )

// Whether one of those only shows what it is given. Another one that saves or shows the same does as much.
const isShowing = (classType: string): boolean => isNamedOutput(classType) && !/^save|saver?$|combine$/i.test(classType)

/**
 * What a class of node is. ComfyUI runs a workflow for its outputs, such as `SaveImage`. It leaves a node alone that
 * no output needs: a loose one, which someone left there, or a patch.
 */
type Role = "output" | "loose" | "unknown"

/**
 * A record doesn't say which nodes are outputs, but someone's runs show it. Nothing runs that no output needs, so a
 * node that ran with nothing reading from it is one. And every output runs when all are asked for, so a node that
 * such a run did without is none. That one came from the cache says nothing: ComfyUI lists every node that it has a
 * result of, also a loose one. Neither does it that another node reads from one somewhere: most of ComfyUI's outputs
 * also pass on what they save.
 */
const rolesIn = ({ byId }: Runs): ((classType: string) => Role) => {
  const [outputs, loose] = [new Set<string>(), new Set<string>()]
  for (const facts of byId.values()) {
    const { holders, isSure, nodes, run, shape } = facts
    const had = hadBy(facts)
    // A patch that sets an input leaves the node behind that held its value.
    for (const { classType } of holders.values()) {
      loose.add(classType)
    }
    // Of a prompt that the run only found, nobody may know that it was for all.
    const isForAll = isSure && run.outputs === undefined && run.leftOut === undefined
    const isAllThere = isForAll && isGood(facts) && isWhole(facts, had)
    for (const { classType, id } of nodes) {
      if (!shape.readers.has(id) && Record.has(run.nodes, id)) {
        outputs.add(classType)
      } else if (isAllThere && !had.has(id)) {
        loose.add(classType)
      }
    }
  }
  return (classType) =>
    outputs.has(classType) || isNamedOutput(classType) ? "output" : loose.has(classType) ? "loose" : "unknown"
}

/**
 * The nodes of a run as numbers. That of two nodes is the same when all that leads there is. What an output is given
 * to save or to show has a number of its own, and for a node that only shows something, that one counts.
 */
interface Results {
  /**
   * What it is to give, as far as one can tell, and what of that surely is an output. What it only shows next to what it
   * saves isn't among those: it isn't kept, and a run can have made the rest without it.
   */
  readonly wanted: ReadonlyArray<number>
  readonly outputs: ReadonlyArray<number>
  /** All that it may have been asked for, with what leads there, and that without what ComfyUI left out for a mistake. */
  readonly asked: ReadonlySet<number>
  readonly given: ReadonlySet<number>
  /** What of that it surely had when it worked, and what ran. */
  readonly had: ReadonlySet<number>
  readonly ran: ReadonlySet<number>
  /** What it may have made before it was cut short, when it had no contact by then, or came later. */
  readonly unseen: ReadonlySet<number>
}

/** Says of two of these runs whether they were to give the same. What the files are called doesn't count. */
export const resultsIn = Function.memoize((runs: Runs) => {
  const roleOf = rolesIn(runs)
  const numberOf = numbering()

  const read = (facts: Facts, shown: (text: string) => string): Results => {
    const { byId, holders, isSure, nodes, run, seeds, shape } = facts
    const givenTo = (id: string): ReadonlyArray<readonly [input: string, value: Json]> => {
      const node = byId.get(id)
      const settings = Array.flatMap(Array.fromIterable(node?.inputs ?? []), ([input, value]) =>
        node === undefined || node.kinds.get(input) === "name" || isSwitchedOff(node.inputs, input)
          ? []
          : [[rowless(input, value), value] as const]
      )
      return [...settings, ...(seeds.get(id) ?? [])]
    }
    const numbers = inTurn(
      byId.keys(),
      (id) => Array.flatMap(givenTo(id), ([, value]) => (isLink(value) && byId.has(value[0]) ? [value[0]] : [])),
      (id, known) => {
        const lines = Array.map(givenTo(id), ([input, value]) =>
          shown(
            isLink(value) ? `${input} from ${known.get(value[0]) ?? "?"} ${value[1]}` : `${input} ${valueText(value)}`
          )
        )
        return numberOf(Array.join([shown(byId.get(id)?.classType ?? ""), ...Array.sort(lines, Order.String)], "\n"))
      }
    )
    const shownIn = (id: string): ReadonlyArray<number> =>
      Array.map(Array.fromIterable(byId.get(id)?.links.values() ?? []), ([source, slot]) =>
        numberOf(`shown ${numbers.get(source) ?? "?"} ${slot}`)
      )
    const numbersOf = (
      ids: Iterable<string>,
      more: (node: Node, number: number) => ReadonlyArray<number>
    ): ReadonlyArray<number> =>
      Array.flatMap(Array.fromIterable(ids), (id) => {
        const [node, number] = [byId.get(id), numbers.get(id)]
        return node === undefined || number === undefined ? [] : more(node, number)
      })
    const wantedOf = (ids: Iterable<string>): ReadonlyArray<number> =>
      numbersOf(ids, ({ classType, id, links }, number) =>
        isShowing(classType) && links.size > 0 ? shownIn(id) : [number]
      )
    const givenBy = (ids: Iterable<string>): ReadonlySet<number> =>
      new Set(
        numbersOf(ids, ({ classType, id }, number) =>
          isShowing(classType) || roleOf(classType) === "output" ? [number, ...shownIn(id)] : [number]
        )
      )

    // ComfyUI leaves out all that needs a node with a mistake.
    const leftOut = needing(
      shape,
      Array.flatMap(run.leftOut ?? [], ({ node = "" }) => [
        node,
        ...Array.map(holders.get(node)?.feeds ?? [], (fed) => fed.node)
      ])
    )
    const withoutLeftOut = (ids: Iterable<string>): ReadonlyArray<string> =>
      Array.filter(Array.fromIterable(ids), (id) => !leftOut.has(id))

    // A node that shows a text and passes it on only holds it here, so what counts is where the text comes from.
    const { outputs } = run
    const targets = Array.flatMap(outputs ?? [], (id) => {
      const value = holders.get(id)?.value
      return isLink(value) ? [value[0]] : [id]
    })
    // The recorder can be told what isn't an id of the workflow, such as the title of a node. Then nobody knows.
    const isUnclear = !Array.every(targets, (id) => byId.has(id) || holders.has(id))
    const isForAll = outputs === undefined || isUnclear
    const withRole = (...roles: ReadonlyArray<Role>): ReadonlyArray<string> =>
      Array.flatMap(nodes, ({ classType, id }) => {
        const role = roleOf(classType)
        return Array.contains(roles, role) && (role === "output" || !shape.readers.has(id)) ? [id] : []
      })
    const likely = withRole("output", "unknown")
    const surelyOut = withoutLeftOut(isForAll ? withRole("output") : targets)
    const saving = Array.filter(surelyOut, (id) => !isShowing(byId.get(id)?.classType ?? ""))
    const all = [...byId.keys()]
    const surely = isForAll ? all : [...upstream(byId, targets)]
    const asked = isSure ? surely : all
    const had = hadBy(facts)
    const isTold = isUnclear || isWhole(facts, had)
    const last = cutShortIn(facts)
    const isUnseen = last !== undefined && (isLate(facts) || !Record.has(run.nodes, last))
    const notMade = needing(shape, isUnseen ? [last] : [])
    return {
      wanted: wantedOf(withoutLeftOut(isForAll ? (likely.length > 0 ? likely : withRole("loose")) : targets)),
      outputs: isUnclear ? [] : wantedOf(saving.length > 0 ? saving : surelyOut),
      asked: givenBy(asked),
      given: givenBy(withoutLeftOut(asked)),
      had: givenBy(Array.filter(withoutLeftOut(surely), (id) => !isTold || had.has(id))),
      ran: givenBy(finishedIn(facts)),
      unseen: givenBy(isUnseen ? Array.filter(withoutLeftOut(asked), (id) => !notMade.has(id)) : [])
    }
  }
  const exactly = Function.memoize((facts: Facts) => read(facts, (text) => text))
  const roughly = Function.memoize((facts: Facts) => read(facts, (text) => withoutMarks(text)))

  const isAmong = (
    wanted: Facts,
    other: Facts,
    partsOf: (results: Results) => readonly [all: ReadonlySet<number>, some: ReadonlySet<number>]
  ): boolean => {
    const resultsOf = other.run.key === wanted.run.key ? exactly : roughly
    const own = resultsOf(wanted)
    const [all, some] = partsOf(resultsOf(other))
    return Array.every(own.outputs, (each) => all.has(each)) && Array.some(own.wanted, (each) => some.has(each))
  }
  const mayBeOf = (wanted: Facts, other: Facts): boolean => isAmong(wanted, other, ({ asked, given }) => [asked, given])

  // Whether a prompt with this id may be for it, when nobody knows what it is for.
  const byPrompt = Function.memoize((_wanted: Facts) => new Map<string, boolean>())
  const mayBeUnder = (wanted: Facts, promptId: string): boolean => {
    const known = byPrompt(wanted)
    const mayBe = known.get(promptId) ?? Array.some(runs.jobs.get(promptId) ?? [], (job) => mayBeOf(wanted, job))
    known.set(promptId, mayBe)
    return mayBe
  }

  return {
    /**
     * Whether another run may have given all that this one would, or may still: its texts can be the same when two
     * keys hid them, and what isn't known to be an output can be loose. It doesn't matter what is missing in its
     * record. ComfyUI would leave that out again, or a node would block it again, and a run that came late didn't see it.
     */
    mayGive: (wanted: Facts, other: Facts): boolean => {
      const { promptId } = other.run
      return mayBeOf(wanted, other) || (!other.isSure && promptId !== undefined && mayBeUnder(wanted, promptId))
    },
    /** Whether another run may have made it all before it failed or was interrupted, and nobody saw that. */
    mayHaveMade: (wanted: Facts, other: Facts): boolean => isAmong(wanted, other, ({ unseen }) => [unseen, unseen]),
    /**
     * Whether another run made all that this one is to give. The cache tells less: one that was asked for a single
     * output has the others there too when an earlier run made them.
     */
    hasMade: (wanted: Facts, other: Facts, isCacheEnough: boolean): boolean => {
      const own = exactly(wanted)
      const { had, ran } = exactly(other)
      const made = isCacheEnough ? had : ran
      return (
        other.run.key === wanted.run.key && own.wanted.length > 0 && Array.every(own.wanted, (each) => made.has(each))
      )
    }
  }
})
