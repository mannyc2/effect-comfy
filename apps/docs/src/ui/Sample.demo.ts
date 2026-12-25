import { Array, pipe, Record, String } from "effect"
import type { Component } from "effect/ui"
import type { Code } from "../data/Doc.ts"
import { code, demo } from "../design/demo.ts"
import { to, words, yesNo } from "../design/knobs.ts"
import { linesOf, type Mark } from "../engine/tokens.ts"
import { Sample } from "./Sample.ts"

const file = words("file", "workflow.ts")
/** It isn't in the code, since it is the compiler that says it. */
const isRefused = yesNo("isRefused")

/** What each name holds, as the build knows it. */
const holds = { model: "MODEL", vae: "VAE", latent: "LATENT", images: "IMAGE" }

const wired = (source: string): ReadonlyArray<Mark> =>
  Array.flatMap(Record.toEntries(holds), ([name, wire]) =>
    pipe(
      Array.fromIterable(String.matchAll(source, new RegExp(`\\b${name}\\b(?!:)`, "g"))),
      Array.map(({ index = 0 }) => ({
        start: index,
        end: index + name.length,
        token: { wire, type: `const ${name}: Output<"${wire}">` }
      }))
    )
  )
const colored = (source: string): Code => ({ source, lines: linesOf(source, wired(source)) })

const right = colored("const images = Nodes.VAEDecode({\n  samples: latent,\n  vae\n})")
const wrong: Code = {
  ...colored("const images = Nodes.VAEDecode({\n  samples: model,\n  vae\n})"),
  errors: [{ line: 1, text: "Type 'Output<\"MODEL\">' is not assignable to type 'Output<\"LATENT\">'." }]
}

export const SampleDemo = demo<Component.Props<typeof Sample>>({
  name: "Sample",
  says: "Code to take along. The build colors it and asks the compiler about it, so a name can say its type and lead to the reference. A long line goes on under itself, and no code scrolls sideways.",
  code: code`Sample(h, {
  key: "decode",
  props: {
    file: ${file},
    code: samples.decode
  }
})`,
  view: (h, { get, key }) =>
    Sample(h, {
      key,
      props: { file: get(file) === "" ? undefined : get(file), code: get(isRefused) ? wrong : right }
    }),
  states: [
    { name: "The compiler refuses it", settings: to(isRefused, true) },
    { name: "Without a file", settings: to(file, "") }
  ],
  isWide: true,
  props: {
    code: "The source, its tokens by line, and what the compiler says is wrong.",
    file: "The file it goes in."
  },
  keys: [
    [["\u{2190}", "\u{2192}"], "go from name to name, and say the type of each"],
    [["Esc"], "takes the type away"]
  ]
})
