/** Opens the way that someone walked on the workbench, as if it were a file of theirs. */
import { Array, Effect, Option, Record, String } from "effect"
import { Command } from "effect/ui"
import { PageMissing } from "../../data/Pages.ts"
import { Inbox } from "../../open/Inbox.ts"
import { jsonOf } from "../../value/json.ts"
import { Chain, endsOf, promptOf } from "./chain.ts"
import { GetNode } from "./queries.ts"
import { startValues } from "./values.ts"

/** The workbench has a file's name over it. */
const nameOf = (chain: Chain, titleOf: (name: string) => string): string => {
  const [start, end] = Array.map(endsOf(chain), (node) =>
    titleOf(Option.getOrElse(Array.get(chain.nodes, node), () => ""))
  )
  return String.replaceAll(`${start === end ? `Only ${start}` : `From ${start} to ${end}`}.json`, /[\\/:]+/g, " ")
}

export class OpenChain extends Command.Service<OpenChain>()("docs/tools/OpenChain", {
  args: { chain: Chain },
  error: PageMissing,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const nodes = yield* Effect.context<GetNode>()
      const { put } = yield* Inbox
      return Effect.fnUntraced(function* ({ chain }) {
        const cards = yield* Effect.forEach(
          Array.dedupe(chain.nodes),
          (name) => Effect.map(GetNode.get({ name }), (card) => [name, card] as const),
          { concurrency: 4 }
        ).pipe(Effect.provide(nodes))
        const known = Record.fromEntries(cards)
        const prompt = promptOf(chain, (name) =>
          Option.match(Record.get(known, name), { onNone: () => ({}), onSome: ({ fields }) => startValues(fields) })
        )
        const file = nameOf(chain, (name) =>
          Option.match(Record.get(known, name), { onNone: () => name, onSome: ({ title }) => title })
        )
        yield* put({ file: new File([jsonOf(prompt, 2)], file, { type: "application/json" }), isOnDisk: false })
      })
    })
  )
}
