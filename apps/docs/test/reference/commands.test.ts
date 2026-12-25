import { NodeServices, NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Layer, Option, Order, String } from "effect"
import { FetchHttpClient } from "effect/http"
import { kebab } from "../../scripts/reference/calls.ts"
import { everyCommand, grouped, helpOf, written } from "../../scripts/reference/commands.ts"

const root = `${import.meta.dirname}/../../../..`

/** What the commands ask for. Reading their help calls nothing. */
const services = Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

layer(services)("the page of commands", (it) => {
  it.effect("has every command under a heading", () =>
    Effect.gen(function* () {
      const paths = yield* everyCommand
      assert.deepInclude(paths, ["run"])
      assert.deepInclude(paths, ["trace", "show"])
      const { groups, left } = grouped(Array.map([...paths, ["something-new"]], (path) => ({ path })))
      assert.deepStrictEqual(left, [{ path: ["something-new"] }])
      assert.lengthOf(
        Array.flatMap(groups, ({ commands }) => commands),
        paths.length
      )
    })
  )

  it.effect("says of every flag what it is, and not only its name again", () =>
    Effect.gen(function* () {
      const silent = yield* Effect.forEach(yield* everyCommand, (path) =>
        Effect.map(helpOf(path), ({ flags }) =>
          Array.flatMap(flags, ({ description, name }) =>
            Option.exists(description, (says) => says !== "" && kebab(says) !== name)
              ? []
              : [`${Array.join(path, " ")} --${name}`]
          )
        )
      )
      assert.deepStrictEqual(Array.flatten(silent), [])
    })
  )

  it.effect("has every variable that the CLI reads", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const read = yield* Effect.forEach(["apps/cli/src", "packages/effect-comfy/src"], (folder) =>
        Effect.flatMap(fs.readDirectory(`${root}/${folder}`, { recursive: true }), (files) =>
          Effect.forEach(
            Array.filter(files, (file) => String.endsWith(file, ".ts")),
            (file) => fs.readFileString(`${root}/${folder}/${file}`),
            { concurrency: 16 }
          )
        )
      )
      // ComfyUI has types of inputs with such names too, so only what is read as a setting counts.
      const names = Array.flatMap(Array.flatten(read), (text) =>
        Array.map(
          Array.fromIterable(String.matchAll(text, /Config\.\w+\((?:[\w.]+, )?"(COMFY[A-Z_]+)"/g)),
          ([, name = ""]) => name
        )
      )
      const said = written(yield* fs.readFileString(`${root}/apps/cli/src/Cli.ts`))
      assert.deepStrictEqual(
        Array.sort(
          Array.filter(Array.fromIterable(said.keys()), (name) => String.startsWith(name, "COMFY")),
          Order.String
        ),
        Array.sort(Array.dedupe(names), Order.String)
      )
    })
  )
})
