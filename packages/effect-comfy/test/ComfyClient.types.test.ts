import { expectTypeOf, it } from "@effect/vitest"
import type { Effect } from "effect"
import type { RpcClient, RpcGroup } from "effect/rpc"
import type { ComfyClient, ComfyError, ComfyRpcs, ComfySchema } from "../src/index.ts"
import type { ClusterClient } from "../src/host/index.ts"
import type { ComfyPool } from "../src/pool/index.ts"
import { Samples } from "../src/testing/index.ts"

declare const comfy: ComfyClient.ComfyClient["Service"]
declare const pool: ComfyPool.PoolClient["Service"]
declare const cluster: ClusterClient.ClusterClient["Service"]
declare const path: ComfySchema.WorkflowPath
declare const control: ClusterClient.ClusterControl["Service"]

// Only their types are read: none of these runs.
const byName = () => ({
  queue: comfy("GetQueue"),
  features: comfy("GetFeatures"),
  withUndefined: comfy("GetQueue", undefined),
  withOptions: comfy("GetQueue", undefined, { headers: {} }),
  pool: pool("GetQueue"),
  cluster: cluster("GetQueue"),
  control: control("ListBackends")
})

const oneOfTwo = (tag: "GetFeatures" | "GetQueue") => comfy(tag)

const refused = () => [
  // @ts-expect-error `Run` takes a workflow
  comfy("Run"),
  // @ts-expect-error `Run` takes the API format, not the editor's
  comfy("Run", { workflow: Samples.txt2imgEditor }),
  // @ts-expect-error a node has inputs, though there may be none
  comfy("QueuePrompt", { workflow: { "1": { class_type: "LoadImage" } } }),
  // @ts-expect-error `SaveWorkflow` takes the editor's format
  comfy("SaveWorkflow", { path, workflow: Samples.txt2img }),
  // @ts-expect-error `ListJobs` takes an object, though it may be empty
  comfy("ListJobs"),
  // @ts-expect-error `GetQueue` takes no payload
  comfy("GetQueue", {}),
  // @ts-expect-error not a procedure
  comfy("GetQueues")
]

it("calls a procedure without a payload by name alone, on every client", () => {
  type Calls = ReturnType<typeof byName>
  expectTypeOf<Calls["queue"]>().toEqualTypeOf<Effect.Effect<ComfySchema.Queue, ComfyError.ComfyRequestError>>()
  expectTypeOf<Calls["withUndefined"]>().toEqualTypeOf<Calls["queue"]>()
  expectTypeOf<Calls["withOptions"]>().toEqualTypeOf<Calls["queue"]>()
  expectTypeOf<Effect.Success<Calls["pool"]>>().toEqualTypeOf<ComfySchema.Queue>()
  expectTypeOf<Effect.Success<Calls["cluster"]>>().toEqualTypeOf<ComfySchema.Queue>()
  expectTypeOf<Effect.Success<Calls["control"]>>().not.toBeAny()
  expectTypeOf<Effect.Success<ReturnType<typeof oneOfTwo>>>().toEqualTypeOf<
    ComfySchema.Queue | Effect.Success<Calls["features"]>
  >()
  expectTypeOf<typeof refused>().toBeFunction()
})

it("keeps the call of one procedure readable from the client's type", () => {
  type ListModels = typeof comfy<"ListModels">
  expectTypeOf<Parameters<ListModels>[1]>().toEqualTypeOf<{ readonly folder: string }>()
})

it("is the client `RpcClient.make` gives, both ways", () => {
  type Made = RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof ComfyRpcs.ComfyRpcs>>
  expectTypeOf<Made>().toExtend<ComfyClient.ComfyClient["Service"]>()
  expectTypeOf<ComfyClient.ComfyClient["Service"]>().toExtend<Made>()
})
