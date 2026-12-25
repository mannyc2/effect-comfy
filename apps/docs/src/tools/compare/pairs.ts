/**
 * What two workflows have in common: each node of one with the node of the
 * other that does the same, what those two are set to that differs, and the
 * nodes that only one of them has.
 */
import { Array, Equal, Option, Predicate, Record, Schema, String } from "effect"
import { ApiWorkflow, NodeSpec } from "effect-comfy/workflow"
import type { Specs } from "../../engine/code.ts"

/** Which of two workflows has something. */
export const Whose = Schema.Literals(["a", "b", "both"])
export type Whose = typeof Whose.Type

/**
 * What an input that isn't the same in both is about. What someone `asked`
 * for is the prompt or the seed. It is `set` to another value, or `wired` to
 * another node. It only `follows` when its wire comes from a node that the
 * other one lacks, which says it all.
 */
export type About = "asked" | "set" | "wired" | "follows"

/** An input that isn't the same in both: a value, a link, or nothing on one side. */
export interface Unlike {
  readonly key: string
  readonly a?: unknown
  readonly b?: unknown
  readonly about: About
}

/** One node of the drawing that has both. */
export interface Pair {
  /** Its name there. */
  readonly id: string
  readonly whose: Whose
  readonly classType: string
  /** The ids that the workflows have for it. */
  readonly a?: string
  readonly b?: string
  readonly unlike: ReadonlyArray<Unlike>
  /** The node of the other workflow that is wired to the same input in its place. */
  readonly instead?: string
}

const lastPart = (key: string): string => key.slice(key.lastIndexOf(".") + 1)

const seeds = ["seed", "noise_seed"]
/** Longer than any name, so it can only be something that someone wrote. */
const prose = 60

const specOf = (specs: Specs, classType: string, key: string) =>
  Option.flatMap(Record.get(specs, classType), ({ inputs }) => Array.findFirst(inputs, ({ name }) => name === key))

export const isAsked = (specs: Specs, classType: string, key: string, value: unknown): boolean =>
  Array.contains(seeds, lastPart(key)) ||
  key === "filename_prefix" ||
  Option.match(specOf(specs, classType, key), {
    onNone: () => Predicate.isString(value) && value.length > prose,
    onSome: ({ spec }) =>
      NodeSpec.InputSpec.guards.String(spec)
        ? spec.multiline
        : NodeSpec.InputSpec.guards.Combo(spec) && spec.upload !== undefined
  })

type Nodes = ApiWorkflow.Nodes

const classIn = (workflow: Nodes, id: string): string =>
  Option.match(Record.get(workflow, id), { onNone: () => "", onSome: ({ class_type: classType }) => classType })

// 3.1 can come out of a file as 3.1000000000000005.
const isNear = (one: unknown, other: unknown): boolean =>
  Predicate.isNumber(one) &&
  Predicate.isNumber(other) &&
  Math.abs(one - other) <= 1e-9 * Math.max(1, Math.abs(one), Math.abs(other))

interface Place {
  readonly reader: string
  readonly key: string
}

/** The inputs that each node is wired to. */
const placesIn = (workflow: Nodes): ReadonlyMap<string, ReadonlyArray<Place>> => {
  const places = new Map<string, ReadonlyArray<Place>>()
  for (const [reader, { inputs }] of Record.toEntries(workflow)) {
    for (const [key, value] of Record.toEntries(inputs)) {
      const link = ApiWorkflow.followLink(workflow, value)
      if (Option.isSome(link)) {
        const { id } = link.value
        places.set(id, [...(places.get(id) ?? []), { reader, key }])
      }
    }
  }
  return places
}

/** The nodes of `a` and `b` as they pair up, by the ids of `a`. */
type Partners = ReadonlyMap<string, string>

/**
 * The library pairs a node by what goes into it. Where one of two prompts is
 * gone, that leaves it open which one, and where they go says it: a positive
 * prompt goes with a positive one.
 */
const byPlace = (a: Nodes, b: Nodes, partners: Partners, removed: ReadonlyArray<string>): Partners => {
  const [inA, inB] = [placesIn(a), placesIn(b)]
  const shared = (one: string, other: string): number =>
    Array.countBy(
      inA.get(one) ?? [],
      ({ key, reader }) =>
        Array.some(inB.get(other) ?? [], (place) => place.key === key && partners.get(reader) === place.reader)
    )
  const isFirst = (id: string): boolean => Array.some(inA.get(id) ?? [], ({ key }) => /positive|^cond/.test(key))
  const better = new Map(partners)
  for (const lost of removed) {
    const rival = Array.findFirst(better, ([one, other]) => {
      if (classIn(a, one) !== classIn(a, lost)) {
        return false
      }
      const [own, its] = [shared(lost, other), shared(one, other)]
      return own > its || (own === its && own > 0 && isFirst(lost) && !isFirst(one))
    })
    if (Option.isSome(rival)) {
      const [one, other] = rival.value
      better.delete(one)
      better.set(lost, other)
    }
  }
  return better
}

const isLeft = (partners: Partners) => {
  const taken = new Set(partners.values())
  return { a: (id: string) => !partners.has(id), b: (id: string) => !taken.has(id) }
}

/** Where a side has a wire, the id of the node that it comes from, and whether it has a value there. */
interface Given {
  readonly from: Option.Option<string>
  readonly isValue: boolean
}

const aboutOf = (a: Given, b: Given, left: ReturnType<typeof isLeft>, wasAsked: boolean): About => {
  if (Option.isNone(a.from) && Option.isNone(b.from)) {
    return wasAsked ? "asked" : "set"
  }
  // A value that a wire took the place of can't be seen anywhere else.
  return a.isValue || b.isValue
    ? "wired"
    : Option.exists(a.from, (id) => left.a(id)) || Option.exists(b.from, (id) => left.b(id))
      ? "follows"
      : "wired"
}

export const pairsOf = (a: Nodes, b: Nodes, specs: Specs): ReadonlyArray<Pair> => {
  const { paired, removed } = ApiWorkflow.diff(a, b)
  const partners = byPlace(a, b, new Map(Array.map(paired, ({ after, before }) => [before, after] as const)), removed)
  const left = isLeft(partners)
  const placesA = placesIn(a)
  const linkIn = (workflow: Nodes, value: unknown) => ApiWorkflow.followLink(workflow, value)

  const unlikeOf = (one: string, other: string): ReadonlyArray<Unlike> => {
    const [was, now] = [a[one]?.inputs ?? {}, b[other]?.inputs ?? {}]
    return Array.getSomes(
      Array.map(Array.dedupe([...Record.keys(now), ...Record.keys(was)]), (key) => {
        const [before, after] = [Record.get(was, key), Record.get(now, key)]
        const [first, second] = [Option.getOrUndefined(before), Option.getOrUndefined(after)]
        const [from, to] = [linkIn(a, first), linkIn(b, second)]
        const isSame =
          Option.isSome(from) && Option.isSome(to)
            ? partners.get(from.value.id) === to.value.id && from.value.slot === to.value.slot
            : Option.isNone(from) && Option.isNone(to) && (Equal.equals(first, second) || isNear(first, second))
        return isSame
          ? Option.none()
          : Option.some<Unlike>({
              key,
              ...Record.getSomes({ a: before, b: after }),
              about: aboutOf(
                { from: Option.map(from, ({ id }) => id), isValue: Option.isSome(before) && Option.isNone(from) },
                { from: Option.map(to, ({ id }) => id), isValue: Option.isSome(after) && Option.isNone(to) },
                left,
                isAsked(specs, classIn(b, other), key, first ?? second)
              )
            })
      })
    )
  }

  // A node that only one has can be there in place of one that only the other has.
  const insteadOf = (id: string): Option.Option<string> =>
    Array.findFirst(placesA.get(id) ?? [], ({ key, reader }) =>
      Option.filter(
        Option.flatMap(Option.fromUndefinedOr(partners.get(reader)), (partner) =>
          Option.map(
            Option.flatMap(Option.fromUndefinedOr(b[partner]), ({ inputs }) =>
              Option.flatMap(Record.get(inputs, key), (value) => linkIn(b, value))
            ),
            (link) => link.id
          )
        ),
        (other) => left.b(other)
      )
    )
  const [onlyA, onlyB] = [
    Array.filter(Record.keys(a), (id) => left.a(id)),
    Array.filter(Record.keys(b), (id) => left.b(id))
  ]
  const places = new Map<string, string>()
  for (const id of onlyA) {
    const other = insteadOf(id)
    if (Option.isSome(other) && !places.has(other.value)) {
      places.set(other.value, id)
    }
  }
  const nameOf = new Map([
    ...Array.map(Array.fromIterable(partners), ([one], index) => [`a${one}`, `${index + 1}`] as const),
    ...Array.map(onlyA, (id, index) => [`a${id}`, `${partners.size + index + 1}`] as const),
    ...Array.map(onlyB, (id, index) => [`b${id}`, `${partners.size + onlyA.length + index + 1}`] as const)
  ])
  const named = (side: "a" | "b", id: string | undefined): string | undefined =>
    id === undefined ? undefined : nameOf.get(`${side}${id}`)
  const replaced = new Map(Array.map(Array.fromIterable(places), ([other, one]) => [one, other] as const))
  return [
    ...Array.map(Array.fromIterable(partners), ([one, other]): Pair => ({
      id: named("a", one) ?? one,
      whose: "both",
      classType: classIn(b, other),
      a: one,
      b: other,
      unlike: unlikeOf(one, other)
    })),
    ...Array.map(onlyA, (id): Pair => ({
      id: named("a", id) ?? id,
      whose: "a",
      classType: classIn(a, id),
      a: id,
      unlike: [],
      ...Record.getSomes({ instead: Option.fromUndefinedOr(named("b", replaced.get(id))) })
    })),
    ...Array.map(onlyB, (id): Pair => ({
      id: named("b", id) ?? id,
      whose: "b",
      classType: classIn(b, id),
      b: id,
      unlike: [],
      ...Record.getSomes({ instead: Option.fromUndefinedOr(named("a", places.get(id))) })
    }))
  ]
}

/** The names that the drawing has for the nodes of one of the two. */
export const namesIn = (pairs: ReadonlyArray<Pair>, side: "a" | "b"): Readonly<Record<string, string>> =>
  Record.fromEntries(
    Array.getSomes(Array.map(pairs, ({ id, [side]: own }) => Option.map(Option.fromUndefinedOr(own), (each) => [each, id] as const)))
  )

/** A workflow whose nodes go by the names of the drawing. */
export const renamed = (
  workflow: ApiWorkflow.Nodes,
  names: Readonly<Record<string, string>>
): ApiWorkflow.Nodes => {
  const nameOf = (id: string) => Option.getOrElse(Record.get(names, id), () => id)
  return Record.fromEntries(
    Array.map(Record.toEntries(workflow), ([id, node]) => [
      nameOf(id),
      {
        ...node,
        inputs: Record.map(node.inputs, (value) =>
          Option.match(ApiWorkflow.followLink(workflow, value), {
            onNone: () => value,
            onSome: (source) => [nameOf(source.id), source.slot]
          })
        )
      }
    ])
  )
}

/** Those that say how it is made. */
export const telling = ({ unlike }: Pair): ReadonlyArray<Unlike> =>
  Array.filter(unlike, ({ about }) => about === "set" || about === "wired")
export const asked = ({ unlike }: Pair): ReadonlyArray<Unlike> => Array.filter(unlike, ({ about }) => about === "asked")

/** What someone would call it: the last part of `sampling_mode.seed`. */
export const spokenKey = (key: string): string => String.replaceAll(lastPart(key), "_", " ")
