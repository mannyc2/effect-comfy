import { assert, describe, it } from "@effect/vitest"
import { Array, Effect } from "effect"
import { width } from "../../src/engine/code.ts"
import { statementCode } from "../../src/take/print.ts"
import { read } from "../../src/take/program.ts"
import { ids, pageOf } from "./data.ts"

describe("read and statementCode", () => {
  it.effect(
    "write every workflow of this site as the page has it",
    () =>
      Effect.gen(function* () {
        for (const id of yield* ids) {
          const { typescript } = (yield* pageOf(id)).doc.code
          const { ends, statements } = yield* Effect.fromResult(read(typescript))
          const written = Array.join(
            Array.map(statements, (statement) => statementCode(statement, { width, indent: 0 }).text),
            "\n"
          )
          assert.include(`${typescript.source}\n`, `\n\n${written}\n\nexport const `, id)
          assert.isAbove(ends.length, 0, id)
        }
      }),
    60_000
  )
})
