/** The commands made of the client's procedures, and the ComfyUI that the environment variables have them call. */
import { assert, layer } from "@effect/vitest"
import { Array, Config, Effect, String } from "effect"
import { RpcCli } from "effect-comfy/cli"
import { ComfyConnection } from "effect-comfy"
import { FakeComfy, Samples } from "effect-comfy/testing"
import * as Cli from "../src/Cli.ts"
import { MissingLocalFile } from "../src/commands/local.ts"
import { comfy, comfyWith, folderOf, layerWith, nowhere, refused } from "./comfy.ts"

// Everything that a command prints on stdout, as one text.
const said = (args: ReadonlyArray<string>, variables?: Readonly<Record<string, string>>) =>
  Effect.map(comfy(args, variables), ({ out }) => Array.join(out, "\n"))

layer(layerWith({}), { buildPerTest: true })("A procedure's command", (it) => {
  // A routing flag is read before a command's own, so a field of the same name could not be given.
  it.effect.each(Array.map(Cli.commands, (tag) => String.kebabCase(tag)))(
    "%s has each flag that routes a call once",
    (name) =>
      Effect.gen(function* () {
        const words = String.split(yield* said([name, "--help"]), /\s+/)
        assert.deepStrictEqual(
          Array.filter(words, (word) => Array.contains(["--backend", "--tags", "--affinity"], word)),
          ["--backend", "--tags", "--affinity"]
        )
      })
  )

  it.effect("takes the procedure's fields as flags, and prints its answer as JSON", () =>
    Effect.gen(function* () {
      const at = yield* folderOf({ "fox.json": Samples.txt2img })
      const promptId = /"promptId":"([^"]+)"/.exec(yield* said(["run", at("fox.json")]))?.[1] ?? ""
      assert.include(yield* said(["search-nodes", "--query", "sampler"]), "KSampler")
      assert.include(yield* said(["suggest-nodes", "--node-class", "KSampler", "--output", "LATENT"]), "VAEDecode")
      assert.include(yield* said(["list-jobs", "--limit", "10"]), promptId)
      assert.include(yield* said(["get-job", "--prompt-id", promptId]), '"status": "completed"')
    })
  )

  it.effect("saves, moves and deletes saved workflows, and searches the gallery", () =>
    Effect.gen(function* () {
      yield* comfy(["save-workflow", "--path", "new.json", "--workflow", '{"nodes":[]}', "--yes"])
      yield* comfy(["move-workflow", "--from", "new.json", "--to", "kept/new.json", "--yes"])
      yield* comfy(["delete-workflow", "--path", "api/upscale.json", "--yes"])
      const saved = yield* said(["list-workflows"])
      assert.include(saved, "kept/new.json")
      assert.notInclude(saved, "api/upscale.json")
      assert.include(yield* said(["list-templates"]), "scale-photo")
      const found = yield* said(["search-templates", "--query", "scaling a photo", "--local-only"])
      assert.include(found, "scale-photo")
      assert.notInclude(found, "Builtin")
    })
  )
})

const answered = "Start it there, or set COMFYUI_URL to the address it runs at. Add --log-level debug to see why."

layer(layerWith({}), { buildPerTest: true })("The environment variables", (it) => {
  it.effect("name the ComfyUI to call: itself, a host in front of it, or one that a file describes", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const file = (yield* folderOf({
        "comfy.json": { docker: { image: "not-started" }, port: Number(baseUrl.port) }
      }))("comfy.json")
      const unset = { COMFYUI_URL: "" }
      for (const variables of [
        { COMFYUI_URL: baseUrl.href },
        { ...nowhere, COMFY_HOST_URL: yield* FakeComfy.hostUrl, COMFY_HOST_TOKEN: "s3cret" },
        { ...unset, COMFY_LOCAL: file }
      ]) {
        assert.include(yield* said(["get-system-stats"], variables), "RTX 4090")
      }
      assert.strictEqual(
        yield* said(["up"], { ...unset, COMFY_LOCAL: file }),
        `ComfyUI already runs at http://127.0.0.1:${baseUrl.port}`
      )
    })
  )

  it.effect.each<readonly [variables: Readonly<Record<string, string>>, says: string]>([
    [nowhere, `No answer from ComfyUI at http://127.0.0.1:1/. ${answered}`],
    [
      { COMFYUI_URL: "http://ann:secret@127.0.0.1:1/comfy?token=secret" },
      `No answer from ComfyUI at http://127.0.0.1:1/comfy. ${answered}`
    ],
    [
      { COMFY_HOST_URL: "ws://ann:secret@127.0.0.1:1/rpc" },
      "No answer from the comfy serve host at ws://127.0.0.1:1/rpc, or from the ComfyUI behind it. COMFY_HOST_URL names the host. Add --log-level debug to see why."
    ]
  ])("%j: where nothing answers is said, without a login", ([variables, says]) =>
    Effect.gen(function* () {
      const { err, error } = yield* refused(["get-queue"], variables)
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      assert.strictEqual(err.at(-1), says)
      assert.notInclude(Array.join(err, "\n"), "secret")
    })
  )

  it.effect.each(["up", "down"])("%s says what to set when COMFY_LOCAL is unset", (command) =>
    Effect.gen(function* () {
      const { err, error } = yield* refused([command])
      assert.instanceOf(error, MissingLocalFile)
      assert.include(Array.join(err, "\n"), "Set COMFY_LOCAL to a file")
    })
  )

  it.effect("are read only by a command that calls ComfyUI, and once it is sure to", () =>
    Effect.gen(function* () {
      const broken = { COMFYUI_URL: "gpu.lan:8188", COMFY_HOST_URL: "not a url" }
      const at = yield* folderOf({ "object_info.json": Samples.objectInfo, "fox.json": Samples.txt2imgEditor })
      const saved = ["--object-info", at("object_info.json")]
      yield* comfyWith(["--help"], broken)
      yield* comfyWith(["--version"], broken)
      yield* comfyWith(["convert", at("fox.json"), ...saved], broken)
      yield* comfyWith(["codegen", "--out", at("nodes.ts"), ...saved], broken)

      // What is wrong with the variables would hide that it wants --yes.
      for (const args of [
        ["delete-workflow", "--path", "a.json"],
        ["remove-asset-tags", "00000000-0000-4000-8000-000000000000", "pet"]
      ]) {
        assert.instanceOf((yield* refused(args, broken)).error, RpcCli.ConfirmationRequired)
      }
      for (const args of [["get-system-stats"], ["convert", at("fox.json")], ["codegen", "--out", at("nodes.ts")]]) {
        const { error } = yield* refused(args, broken)
        assert.instanceOf(error, Config.ConfigError)
        assert.include(error.message, "COMFY_HOST_URL")
      }
    })
  )
})
