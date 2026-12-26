/**
 * Which runs were to give the same, and which of them gave it.
 *
 * What has been made, or may still be on its way, must not be offered to be made again. So this takes no guess at
 * which node of one run is which of the other: it goes by all that leads to a result, with its seeds.
 */
import { Array, Function, Option, Order, Record } from "effect"
import { isLink } from "../../internal/apiGraph.ts"
import { type Facts, isGood, type Runs, upstream } from "./facts.ts"
import { withoutMarks } from "./hiding.ts"
import { inTurn, numbering } from "./shapes.ts"
import { type Json, valueText } from "./values.ts"

// The nodes of which a run has the result: they ran, or came from the cache.
const hadBy = ({ run }: Facts): ReadonlySet<string> => new Set([...Record.keys(run.nodes), ...run.cached])

/**
 * Whether a record has all that its run did. One that found its prompt finished has nothing of it. One that came to it
 * later has only the rest, which shows in a node that ran without a result of what it reads from.
 */
const isWhole = ({ byId, run }: Facts, had: ReadonlySet<string>): boolean =>
  had.size > 0 &&
  Array.every(Record.keys(run.nodes), (id) =>
    Array.every(Array.fromIterable(byId.get(id)?.links.values() ?? []), ([source]) => had.has(source))
  )

/**
 * Whether a class is called as the output nodes of ComfyUI and of the well-known node packs are. ComfyUI has others
 * too, and `ModelMergeMochiPreview` is none.
 */
export const isNamedOutput = (classType: string): boolean =>
  /^(?:save|preview|show|display)|(?:saver?|viewer)$|^(?:image comparer \(rgthree\)|vhs_videocombine)$/i.test(classType)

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
    const { holders, nodes, run, shape } = facts
    const had = hadBy(facts)
    // A patch that sets an input leaves the node behind that held its value.
    for (const { classType } of holders.values()) {
      loose.add(classType)
    }
    const isAllThere = isGood(facts) && run.outputs === undefined && run.leftOut === undefined && isWhole(facts, had)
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

/** The nodes of a run as numbers. That of two nodes is the same when all that leads there is. */
interface Results {
  /** What it is to give, as far as one can tell, and what of that surely is an output. */
  readonly wanted: ReadonlyArray<number>
  readonly outputs: ReadonlyArray<number>
  /** All that it was asked for, with what leads there, and that without what ComfyUI left out for a mistake. */
  readonly asked: ReadonlySet<number>
  readonly given: ReadonlySet<number>
  /** What of that it had, as far as its record shows, and what ran. */
  readonly had: ReadonlySet<number>
  readonly ran: ReadonlySet<number>
}

/** Says of two of these runs whether they were to give the same. What the files are called doesn't count. */
export const resultsIn = Function.memoize((runs: Runs) => {
  const roleOf = rolesIn(runs)
  const numberOf = numbering()

  const read = (facts: Facts, shown: (text: string) => string): Results => {
    const { byId, holders, nodes, run, seeds, shape } = facts
    const givenTo = (id: string): ReadonlyArray<readonly [input: string, value: Json]> => {
      const node = byId.get(id)
      const settings = Array.filter(
        Array.fromIterable(node?.inputs ?? []),
        ([input]) => node?.kinds.get(input) !== "name"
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
    const numbersOf = (ids: Iterable<string>): ReadonlyArray<number> =>
      Array.getSomes(Array.map(Array.fromIterable(ids), (id) => Option.fromUndefinedOr(numbers.get(id))))

    // ComfyUI leaves out all that needs a node with a mistake.
    const leftOut = new Set<string>()
    const mistaken = Array.flatMap(run.leftOut ?? [], ({ node = "" }) => [
      node,
      ...Array.map(holders.get(node)?.feeds ?? [], (fed) => fed.node)
    ])
    for (let id = mistaken.pop(); id !== undefined; id = mistaken.pop()) {
      if (!leftOut.has(id)) {
        leftOut.add(id)
        mistaken.push(...Array.map(shape.readers.get(id) ?? [], (reader) => reader.id))
      }
    }
    const withoutLeftOut = (ids: Iterable<string>): ReadonlyArray<string> =>
      Array.filter(Array.fromIterable(ids), (id) => !leftOut.has(id))

    const { outputs } = run
    const targets = outputs !== undefined && Array.every(outputs, (id) => byId.has(id)) ? outputs : undefined
    const withRole = (...roles: ReadonlyArray<Role>): ReadonlyArray<string> =>
      Array.flatMap(nodes, ({ classType, id }) => {
        const role = roleOf(classType)
        return Array.contains(roles, role) && (role === "output" || !shape.readers.has(id)) ? [id] : []
      })
    const likely = withRole("output", "unknown")
    const asked = targets === undefined ? [...byId.keys()] : [...upstream(byId, targets)]
    const given = withoutLeftOut(asked)
    const had = hadBy(facts)
    return {
      wanted: numbersOf(withoutLeftOut(targets ?? (likely.length > 0 ? likely : withRole("loose")))),
      outputs: numbersOf(withoutLeftOut(targets ?? withRole("output"))),
      asked: new Set(numbersOf(asked)),
      given: new Set(numbersOf(given)),
      had: new Set(numbersOf(isWhole(facts, had) ? Array.filter(given, (id) => had.has(id)) : given)),
      ran: new Set(numbersOf(Record.keys(run.nodes)))
    }
  }
  const exactly = Function.memoize((facts: Facts) => read(facts, (text) => text))
  const roughly = Function.memoize((facts: Facts) => read(facts, (text) => withoutMarks(text)))

  return {
    /**
     * Whether another run may have given all that this one would, or may still: its texts can be the same when two
     * keys hid them, and what isn't known to be an output can be loose. It doesn't matter what is missing in its
     * record. ComfyUI would leave that out again, or a node would block it again, and a run that came late didn't see it.
     */
    mayGive: (wanted: Facts, other: Facts): boolean => {
      const resultsOf = other.run.key === wanted.run.key ? exactly : roughly
      const own = resultsOf(wanted)
      const { asked, given } = resultsOf(other)
      return Array.every(own.outputs, (each) => asked.has(each)) && Array.some(own.wanted, (each) => given.has(each))
    },
    /**
     * Whether another run, which worked, made all that this one is to give. The cache tells less: one that was asked
     * for a single output has the others there too when an earlier run made them.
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
