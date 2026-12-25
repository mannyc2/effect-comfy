import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Record } from "effect"
import { NodeSpec } from "effect-comfy/workflow"
import { functionCode } from "../../src/take/fn.ts"
import { functionNameOf } from "../../src/take/names.ts"
import { type Offer, offersOf } from "../../src/take/offers.ts"
import { read } from "../../src/take/program.ts"
import { built, canonical, nodesFor, originalOf, withoutNew } from "./built.ts"
import { ids, pageOf } from "./data.ts"

const picks: Readonly<Record<string, (offer: Offer) => boolean>> = {
  "what is picked at first": ({ isFirst }) => isFirst,
  "all that can be picked": () => true,
  nothing: () => false
}

describe("functionCode", () => {
  for (const [what, isPicked] of Record.toEntries(picks)) {
    it.effect(
      `gives every workflow of this site for its own values, with ${what} as inputs`,
      () =>
        Effect.gen(function* () {
          const wrong: Array<string> = []
          for (const id of yield* ids) {
            const { doc, recipe } = yield* pageOf(id)
            const { definitions, workflow } = yield* originalOf(id)
            const program = yield* Effect.fromResult(read(doc.code.typescript))
            const offers = offersOf(doc, Option.some(program))
            const picked = Array.map(Array.filter(offers, isPicked), (offer) => ({ offer, name: offer.name }))
            const name = functionNameOf(id)
            const { source } = functionCode({ doc, program, offers, picked, name, about: recipe.title })
            const specs = NodeSpec.fromObjectInfo(definitions)
            const made = yield* built(
              source,
              name,
              nodesFor(specs),
              Record.fromEntries(Array.map(picked, ({ name: called, offer }) => [called, offer.value]))
            )
            const [own, given] = [canonical(workflow), canonical(withoutNew(made, workflow, specs))]
            if (own.join("\n") !== given.join("\n")) {
              const [a, b] = [Array.difference(own, given), Array.difference(given, own)]
              wrong.push(`${id}: ${a[0]?.slice(0, 600)}\n     ${b[0]?.slice(0, 600)}`)
            }
          }
          assert.deepStrictEqual(wrong, [])
        }),
      300_000
    )
  }
})
