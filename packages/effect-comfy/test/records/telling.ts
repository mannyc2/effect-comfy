/** What `RunHistory` finds, on one line each, for its tests. */
import { Array, Option, Predicate } from "effect"
import { RunHistory, type RunRecord } from "../../src/records/index.ts"
import { failed, run, type Settings, type Workflow } from "./pictures.ts"

export const only = <A>(found: Option.Option<A>): A => Option.getOrThrow(found)

export const idsOf = (nodes: ReadonlyArray<RunHistory.NodeRef>): string =>
  Array.join(
    Array.map(nodes, ({ node: its }) => its),
    "+"
  )

/** The classes of nodes, each with those of its helpers. */
export const classesOf = (nodes: ReadonlyArray<RunHistory.NodeWithHelpers>): string =>
  nodes.length === 0
    ? "nothing"
    : Array.join(
        Array.map(nodes, ({ classType, helpers }) =>
          helpers.length === 0
            ? classType
            : `${classType} (${Array.join(
                Array.map(helpers, (each) => each.classType),
                ", "
              )})`
        ),
        "+"
      )

const shown = (value: unknown): string =>
  Predicate.isString(value) || Predicate.isNumber(value) || Predicate.isBoolean(value) ? `${value}` : "something else"

/** What a difference is about, on one line. Its nodes go by their ids, or by what `nameOf` calls them. */
export const told = (
  difference: RunHistory.Difference,
  nameOf: (nodes: ReadonlyArray<RunHistory.NodeRef>) => string = idsOf
): string =>
  RunHistory.Difference.match(difference, {
    Inputs: ({ inputs, nodes }) =>
      `${nameOf(nodes)} ${Array.join(
        Array.map(inputs, ({ input, other, own }) => `${input} ${shown(own)} to ${shown(other)}`),
        ", "
      )}`,
    Nodes: ({ other, own, readers }) =>
      `${classesOf(own)} to ${classesOf(other)}, read by ${readers.length === 0 ? "nothing" : nameOf(readers)}`
  })

export const allTold = (differences: ReadonlyArray<RunHistory.Difference>) =>
  Array.map(differences, (each) => told(each))

/** Its kind first, then what it names. */
export const whyTold = (why: RunHistory.Why): ReadonlyArray<string> =>
  RunHistory.Why.match(why, {
    NotSettings: ({ _tag, differences }) => [_tag, ...allTold(differences)],
    Setting: ({ _tag, differences }) => [_tag, ...allTold(differences)],
    Surroundings: ({ _tag, what }) => [_tag, what],
    Unclear: ({ _tag, differences }) => [_tag, ...allTold(differences)],
    Unknown: ({ _tag }) => [_tag]
  })

export const fixTold = (fix: RunHistory.Fix): string =>
  RunHistory.Fix.match(fix, {
    Again: () => "again",
    Change: ({ changes }) => Array.join(allTold(changes), " and "),
    LeaveOut: ({ nodes }) => `without ${classesOf(nodes)}`
  })

export const troubleOf = (own: RunRecord.RunRecord, others: ReadonlyArray<RunRecord.RunRecord>, isBlack = false) =>
  only(RunHistory.trouble(RunHistory.make([...others, own], { isBlack: (each) => isBlack && each === own }), own.id))

export const whyOf = (own: RunRecord.RunRecord, ...others: ReadonlyArray<RunRecord.RunRecord>) =>
  whyTold(troubleOf(own, others).why)

export const fixesOf = (own: RunRecord.RunRecord, ...others: ReadonlyArray<RunRecord.RunRecord>) =>
  Array.map(troubleOf(own, others).fixes, (each) => fixTold(each))

export const differences = (own: Settings | Workflow, other: Settings | Workflow) =>
  RunHistory.Why.match(troubleOf(run(20, own, failed("9", "SaveImage")), [run(10, other)]).why, {
    NotSettings: (each): ReadonlyArray<RunHistory.Difference> => each.differences,
    Setting: (each) => each.differences,
    Surroundings: () => [],
    Unclear: (each) => each.differences,
    Unknown: () => []
  })
