import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option } from "effect"

import { declares, withLinks } from "../../scripts/guides/names.ts"
import { linksIn, readGuide } from "../../scripts/guides/words.ts"

const about = "---\ntitle: One\nsummary: Two\nsection: Runs you can rely on\nnext: three\n---\n\n"
const find = (code: string) =>
  Array.contains(["Run", "GetQueue", "Interrupt"], code) ? Option.some(`/${code}`) : Option.none()
const linked = (words: string) =>
  Effect.map(readGuide("one", `${about}${words}`), ({ intro }) => linksIn(withLinks(intro, (code) => find(code))))

describe("the names in a guide's words", () => {
  it.effect("lead to their places, each the first time", () =>
    Effect.gen(function* () {
      const links = yield* linked(
        "`Run` and `Run`, or **`GetQueue`**.\n\n- *`GetQueue`* and `other`\n\n| `Run` |\n| --- |\n| `Interrupt` |"
      )
      assert.deepStrictEqual(links, ["/Run", "/GetQueue", "/Interrupt"])
    })
  )

  it.effect("stay as they are in a heading, and in a link that leads somewhere else", () =>
    Effect.gen(function* () {
      const links = yield* linked("### `Run`\n\n[`GetQueue` there](/elsewhere) and `Run`")
      assert.deepStrictEqual(links, ["/elsewhere", "/Run"])
    })
  )

  it("are the code's own where it declares them, and not where it imports or uses them", () => {
    const code = `import { type Template, Layout as Tidy } from "effect-comfy"
const Boxes = Schema.Struct({ prompt: Schema.String })
type Request = typeof Boxes.Type
class Refused extends Schema.TaggedError<Refused>()("Refused", {}) {}
const used = Tidy.tidy(Boxes, Order)`
    assert.deepStrictEqual(
      Array.filter(
        ["Boxes", "Request", "Refused", "used", "Template", "Layout", "Order", "Box", "Schema.Struct"],
        (name) => declares(code, name)
      ),
      ["Boxes", "Request", "Refused", "used"]
    )
  })
})
