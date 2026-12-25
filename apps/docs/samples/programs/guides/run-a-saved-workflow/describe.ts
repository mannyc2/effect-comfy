// @name postcard.ts
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Comfy } from "./comfy.ts"

const source = ComfySchema.TemplateSource.cases.Saved.make({
  path: ComfySchema.WorkflowPath.make("postcards/autumn.json")
})

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const { parameters } = yield* comfy("DescribeTemplate", { source })
  for (const { address, names, value } of parameters) {
    yield* Console.log(names[0] ?? address, "=", value)
  }
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
