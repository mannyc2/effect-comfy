/**
 * What the clients of a host of several ComfyUIs are told when a call can't be
 * done there, as one that knows a single ComfyUI understands it.
 */
import { assert, layer } from "@effect/vitest"
import { Effect, Record, Stream } from "effect"
import { RpcClientError } from "effect/rpc"
import { type ComfyClient, ComfyConnection, ComfyError } from "../../src/index.ts"
import type { ClusterClient } from "../../src/host/index.ts"
import { PoolRouting } from "../../src/pool/index.ts"
import { adminToken, openHost, openPoolHost } from "../hosts.ts"
import { only, refused, up } from "../network.ts"
import { gpu0, gpu1, gpu2, openFake, openPool, Platform } from "../pools.ts"
import { workflow } from "../runs.ts"
import { loading, uploadTo } from "../uploads.ts"

type Comfy = ComfyClient.ComfyClient["Service"]

// Each at a host whose `gpu-0` takes no files, whose `gpu-1` has a photo, and whose `gpu-2` is drained.
const failures = {
  Unauthorized: (comfy: Comfy) =>
    Effect.flip(Stream.runHead(PoolRouting.withBackend(comfy("SubscribeLogs", {}), gpu0))),
  UnknownBackend: (comfy: Comfy) => Effect.flip(PoolRouting.withBackend(comfy("GetQueue"), "gpu-9")),
  BackendRequired: (comfy: Comfy) => Effect.flip(comfy("GetSystemStats")),
  NoAvailableBackend: (comfy: Comfy) =>
    Effect.flip(PoolRouting.withBackend(comfy("QueuePrompt", { workflow: workflow("KSampler") }), gpu2)),
  UploadNotCopied: (comfy: Comfy) =>
    Effect.flip(PoolRouting.withBackend(comfy("QueuePrompt", { workflow: loading("photo.png") }), gpu0))
}

layer(Platform)("A ComfyClient of a host of several ComfyUIs", (test) => {
  test.effect.each<readonly [error: keyof typeof failures, status: number]>([
    ["Unauthorized", 401],
    ["UnknownBackend", 404],
    ["BackendRequired", 400],
    ["NoAvailableBackend", 503],
    ["UploadNotCopied", 502]
  ])("is given the pool's %s as an answer of status %s", ([error, status]) =>
    Effect.gen(function* () {
      const pool = yield* openPool([{}, {}, {}])
      yield* uploadTo(pool, gpu1, "photo.png", "a photo")
      yield* pool.reach(gpu0, { ...up, http: only("/api/upload/image", refused) })
      yield* pool.backends.drain(gpu2)
      const comfy = yield* (yield* openPoolHost(pool, { adminToken })).poolClient()
      const failed = yield* failures[error](comfy)
      assert.instanceOf(failed, ComfyError.ComfyRequestError)
      assert.strictEqual(failed.status, status)
    }).pipe(Effect.scoped)
  )
})

const hosts = {
  "of a single ComfyUI": Effect.flatMap(openFake(), ({ connection }) =>
    Effect.provideService(openHost(), ComfyConnection.ComfyConnection, connection)
  ),
  "that leaves them out": Effect.flatMap(openPool([{}]), (pool) => openPoolHost(pool, { cluster: false }))
}

const clusterCalls = {
  ListBackends: (control: ClusterClient.ClusterControl["Service"]) => control("ListBackends"),
  WatchBackends: (control: ClusterClient.ClusterControl["Service"]) => Stream.runDrain(control("WatchBackends"))
}

layer(Platform)("A host without the cluster's procedures", (test) => {
  test.effect.each(Record.keys(hosts))("%s says that it has none, to a call and to a stream", (kind) =>
    Effect.gen(function* () {
      const control = yield* (yield* hosts[kind]).control()
      for (const name of Record.keys(clusterCalls)) {
        const failed = yield* Effect.flip(clusterCalls[name](control))
        assert.instanceOf(failed, RpcClientError.RpcClientError)
        assert.include(failed.message, "The ComfyUI host has no cluster procedures", name)
      }
    }).pipe(Effect.scoped)
  )
})
