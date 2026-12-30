/** References to the values that ComfyUI holds, and what a session knows of them. */
import { Array, Predicate, Record, Result } from "effect"
import { type Call, isOutput, type Output, OutputTypeId } from "../../graph/Graph.ts"
import { ValueNotHeld } from "../SessionError.ts"
import { slotName, Source, valueName } from "./assemble.ts"
import type { Done } from "./results.ts"

export const HeldTypeId: unique symbol = Symbol.for("effect-comfy/NodeSession/Held")

export type HeldTypeId = typeof HeldTypeId

export interface Held<out T extends string = string> extends Output<T> {
  readonly [HeldTypeId]: {
    /** The session that holds it: a name of its own, which opens nothing. */
    readonly session: string
    /** What the add-on has it under. */
    readonly name: string
  }
}

export const isHeld = (value: unknown): value is Held<never> =>
  isOutput(value) && Predicate.hasProperty(value, HeldTypeId)

const refused = (reason: ValueNotHeld["reason"]) => new ValueNotHeld({ reason })

/** What the session called `session` holds, and which nodes gave it. */
export const makeLedger = (session: string) => {
  // By the names the add-on has them under.
  const live = new Set<string>()
  // What the nodes that were run gave, by slot: only what was asked for.
  const given = new WeakMap<Call, ReadonlyMap<number, string>>()
  // The steps that gave it.
  const steps = new Set<string>()

  /** The name of a value that this session holds, or held until it was released. */
  const ownNameOf = (held: Held): Result.Result<string, ValueNotHeld> => {
    const { name, session: holder } = held[HeldTypeId]
    return holder === session ? Result.succeed(name) : Result.fail(refused("OtherSession"))
  }
  /** The name of a value that this session still holds. */
  const nameOf = (held: Held): Result.Result<string, ValueNotHeld> =>
    Result.filterOrFail(
      ownNameOf(held),
      (name) => live.has(name),
      () => refused("Released")
    )

  /**
   * Where an output that a node reads comes from. A node that was run is not run
   * again to be read, not for an output that was not asked for then either,
   * unless it is one of `asked`, which this step runs.
   */
  const sourceIn =
    (asked: ReadonlySet<Call>) =>
    (output: Output): Source => {
      if (isHeld(output)) {
        return Result.match(nameOf(output), {
          onFailure: (error) => Source.Refused({ error }),
          onSuccess: (value) => Source.Held({ value })
        })
      }
      const { node, slot } = output[OutputTypeId]
      if (Predicate.isString(node)) {
        return Source.Refused({ error: refused("OtherWorkflow") })
      }
      const names = asked.has(node) ? undefined : given.get(node)
      if (names === undefined) {
        return Source.Run({ call: node })
      }
      const name = names.get(slot)
      if (name === undefined) {
        return Source.Refused({ error: refused("NotAsked") })
      }
      return live.has(name) ? Source.Held({ value: name }) : Source.Refused({ error: refused("Released") })
    }

  return {
    ownNameOf,
    nameOf,
    sourceIn,

    /** A reference to the value called `name`, which output `slot` of `origin` gave. */
    reference: (origin: Call | string, slot: number, name: string): Held<never> => ({
      [OutputTypeId]: { node: origin, slot },
      [HeldTypeId]: { session, name }
    }),

    /** Whether the program can read the value called `name`. */
    holds: (name: string): boolean => live.has(name),

    /** Whether a call of this session got what `step` gave. */
    knows: (step: string): boolean => steps.has(step),

    /** Remembers what a step gave, for the steps that read it. */
    remember: ({ asked, collected, promptId, purpose }: Done): void => {
      steps.add(promptId)
      for (const [index, { origin, target }] of asked.entries()) {
        // A report holds nothing, and leaves what an earlier step holds of the node.
        const slots = purpose === "hold" ? target.slots : []
        const names = Array.map(slots, (slot) => [slot, valueName(promptId, index, slot)] as const)
        for (const [slot, name] of names) {
          if (Record.has(collected.values, slotName(index, slot))) {
            live.add(name)
          }
        }
        if (!Predicate.isString(origin) && Source.$is("Run")(target.source)) {
          given.set(origin, new Map([...(given.get(origin) ?? []), ...names]))
        }
      }
    },

    /** Remembers a value that the program gave. */
    add: (name: string): void => {
      live.add(name)
    },

    forget: (names: ReadonlyArray<string>): void => {
      for (const name of names) {
        live.delete(name)
      }
    }
  }
}

export type Ledger = ReturnType<typeof makeLedger>
