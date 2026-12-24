/**
 * The members of a value built by `Schema.TaggedUnion`, `Data.taggedEnum`, or
 * a pipe whose last step is `Schema.toTaggedUnion(tag)`, that are functions:
 * `RunEvent.guards.Started`, `Shape.match({...})`, `Shape.cases.Circle.make`,
 * `Step.$is("Done")`, a tagged enum's constructors.
 */
import { Array, Option } from "effect"
import type { Signature } from "./declarations.ts"
import type { Tagged } from "./sources.ts"

/** A member by the names that lead to it, and the signatures it has. */
type Member = readonly [path: ReadonlyArray<RegExp>, signatures: ReadonlyArray<Signature>]

const signature = (
  minArguments: number,
  maxArguments: number,
  returnsFunction: boolean,
  selfFirst = false
): Signature => ({
  minArguments,
  maxArguments,
  returnsFunction,
  selfFirst
})

const anyName = /^/u

// The methods every schema has (`BottomWithoutNew` in Schema.d.ts), none of which gives back a function.
const schemaMethod: ReadonlyArray<Member> = [
  [[/^(?:make|makeOption|makeEffect|annotate|annotateKey|check|rebuild)$/u], [signature(1, Infinity, false)]]
]

/**
 * Each with its signatures as effect's `.d.ts` declares them:
 * `TaggedUnionUtils` and `TaggedUnionMatch` in Schema.d.ts,
 * `TaggedEnum.Constructor` in Data.d.ts. A tagged union is also a schema, and
 * so is each of its cases. `Data.taggedEnum` gives a proxy whose every other
 * member is the constructor of that tag.
 */
const taggedMembers: Readonly<Record<Tagged, ReadonlyArray<Member>>> = {
  TaggedUnion: [
    [[/^guards$/u, anyName], [signature(1, 1, false)]],
    [[/^isAnyOf$/u], [signature(1, 1, true)]],
    // A dual: the value to match comes first, or last.
    [[/^match$/u], [signature(2, 2, false, true), signature(1, 1, true)]],
    [[/^matchOrElse$/u], [signature(3, 3, false, true), signature(2, 2, true)]],
    ...schemaMethod,
    ...Array.map(schemaMethod, ([path, signatures]) => [[/^cases$/u, anyName, ...path], signatures] as const)
  ],
  TaggedEnum: [
    [[/^\$is$/u], [signature(1, 1, true)]],
    [[/^\$match$/u], [signature(1, 1, true), signature(2, 2, false, true)]],
    [[/^[^$]/u], [signature(0, 1, false)]]
  ]
}

/** The signatures of the member of a `Tagged` value that `path` names, if it is a function. */
export const taggedMemberAt = (tagged: Tagged, path: ReadonlyArray<string>): Option.Option<ReadonlyArray<Signature>> =>
  Option.map(
    Array.findFirst(
      taggedMembers[tagged],
      ([patterns]) =>
        patterns.length === path.length &&
        Array.every(Array.zip(patterns, path), ([pattern, name]) => pattern.test(name))
    ),
    ([, signatures]) => signatures
  )
