/**
 * What a host serves to those it lets in: ComfyUI's procedures over either
 * protocol, and its pictures. `HostLogin.test.ts` has whom it lets in,
 * `HostLimits.test.ts` what it reads from anyone else, and `HostHealth.test.ts`
 * its probes.
 */
import { NodeHttpClient } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Bytes, Context, DateTime, Effect, Equal, Formatter, Layer, Option, Queue, Stream, String } from "effect"
import { RpcSerialization } from "effect/rpc"
import { ComfyConnection, ComfyError, ComfyEvents, type ComfyHost, ComfySchema } from "../src/index.ts"
import * as Png from "../src/testing/internal/png.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { FakeComfyNode } from "./FakeComfyNode.ts"
import { bearer, openHost } from "./hosts.ts"
import * as RawHttp from "./rawHttp.ts"
import { inBackground } from "./runs.ts"
import { defectOf } from "./defects.ts"

const saving = (classType: string) => ({
  "3": { class_type: classType, inputs: { seed: 1 } },
  "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
})

const login = bearer(FakeComfy.token)
const picture = FakeComfy.outputImage.filename

layer(FakeComfyNode, { buildPerTest: true })("A host's procedures", (test) => {
  test.effect.each(["websocket", "http"] as const)("run a workflow over %s", (protocol) =>
    Effect.gen(function* () {
      const comfy = yield* (yield* openHost({ protocol })).client()
      const outputs = yield* ComfySchema.outputsOf(comfy("Run", { workflow: saving("KSampler") }))
      assert.deepStrictEqual(ComfySchema.imagesOf(outputs), [FakeComfy.outputImage])
    }).pipe(Effect.scoped)
  )

  test.effect("carry bytes and times in Effect's binary format", () =>
    Effect.gen(function* () {
      const serialization = RpcSerialization.layerSchemaBinary()
      const host = yield* openHost({ serialization })
      const comfy = yield* host.client({ token: FakeComfy.token, serialization })
      const uploaded = yield* comfy("UploadImage", { image: FakeComfy.imageBytes, filename: "binary.png" })
      assert.isTrue(Bytes.Equivalence(yield* comfy("GetImage", uploaded), FakeComfy.imageBytes))
      const streamed = yield* Stream.runCollect(comfy("GetImageStream", uploaded))
      assert.isTrue(Bytes.Equivalence(Bytes.concat(streamed), FakeComfy.imageBytes))
      // The format holds a time in whole milliseconds, and a file's is finer.
      const [saved] = yield* comfy("ListWorkflows")
      assert.deepStrictEqual(saved?.modified, DateTime.makeUnsafe("2025-11-24T16:00:00.250Z"))
    }).pipe(Effect.scoped)
  )

  test.effect("keep the server's paths in a traceback to the host", () =>
    Effect.gen(function* () {
      const comfy = yield* (yield* openHost()).client()
      const promptId = yield* ComfySchema.randomPromptId
      yield* Effect.flip(ComfySchema.outputsOf(comfy("Run", { workflow: saving("Fails"), promptId })))
      const job = yield* comfy("GetJob", { promptId })
      assert.strictEqual(job.status, "failed")
      const { jobs } = yield* comfy("ListJobs", { status: ["failed"] })
      assert.lengthOf(jobs, 1)
      assert.notInclude(Formatter.formatJson([job, jobs]), "File ...")
    }).pipe(Effect.scoped)
  )

  test.effect("tell each caller of the prompts of the others, and of the text these make", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const host = yield* openHost()
      const promptId = yield* ComfySchema.randomPromptId
      const { ChatOutput, ExecutionStart, ProgressText } = ComfyEvents.ServerEvent.cases
      const listener = yield* host.client()
      const heard = yield* inBackground(listener("Events", {}))
      yield* Queue.take(heard)
      yield* Stream.runDrain((yield* host.client())("Run", { workflow: saving("KSampler"), promptId }))
      yield* fake.sendProgressText("9", "Dear Alice,", promptId)
      const message = { kind: "assistant", text: "Dear Alice, no.", replacements: [] } as const
      const from = { prompt_id: promptId, node_id: "9", message_id: "m1", media_tags: [] }
      yield* fake.send("chat.output", { ...message, ...from })
      const started = ExecutionStart.make({ promptId })
      const progress = ProgressText.make({ promptId, nodeId: "9", text: "Dear Alice," })
      const chat = ChatOutput.make({ promptId, nodeId: "9", message: { ...message, messageId: "m1", mediaTags: [] } })
      const events = yield* Stream.runCollect(
        Stream.takeUntil(Stream.fromQueue(heard), (event) => ComfyEvents.ServerEvent.guards.ChatOutput(event))
      )
      const expected = [started, progress, chat]
      assert.deepStrictEqual(
        Array.filter(events, (event) => Array.some(expected, (one) => Equal.equals(one, event))),
        expected
      )
    }).pipe(Effect.scoped)
  )

  test.effect("follow ComfyUI's log for as long as the caller does", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const comfy = yield* (yield* openHost()).client()
      yield* fake.log("held\n")
      const [entry] = yield* Stream.runCollect(Stream.take(comfy("SubscribeLogs", { backlog: true }), 1))
      assert.strictEqual(entry?.text, "held\n")
      yield* Stream.runHead(Stream.filter(fake.logSubscribers, (ids) => ids.length === 0))
    }).pipe(Effect.scoped)
  )

  // `any` came later than the procedure: an `Interrupt` without either says nothing of what to stop.
  test.effect("do not take an older client's Interrupt for one of everything", () =>
    Effect.gen(function* () {
      const { rpc } = yield* openHost()
      const answer = yield* RawHttp.exchange(
        rpc,
        RawHttp.upgrade(rpc, [`Authorization: ${login.authorization}`]),
        RawHttp.frame('{"_tag":"Request","id":"1","tag":"Interrupt","payload":{},"headers":[]}'),
        (received) => String.includes(received, '"_tag":"Exit"')
      )
      assert.include(answer, "Give promptId, or any to interrupt whatever runs")
      assert.deepStrictEqual(yield* (yield* FakeComfy.Fake).posted("/interrupt"), [])
    }).pipe(Effect.scoped)
  )

  test.effect("read answers of ComfyUI larger than what a caller may send", () =>
    Effect.gen(function* () {
      // Node's client holds an answer to the limit that the host sets on a request.
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const connection = Context.get(
        yield* Layer.build(ComfyConnection.layer({ baseUrl }).pipe(Layer.provide(NodeHttpClient.layerNodeHttp))),
        ComfyConnection.ComfyConnection
      )
      const comfy = yield* (yield* openHost({ protocol: "http", maxBodySize: "1 KiB" }, { connection })).client()
      assert.isAbove(Formatter.formatJson(yield* comfy("GetObjectInfo", {})).length, 1024)
    }).pipe(Effect.scoped)
  )

  test.effect("over their rate limit say how long to wait", () =>
    Effect.gen(function* () {
      const rateLimit = { limit: 1, window: "1 minute", procedures: ["GetSystemStats"] } as const
      const comfy = yield* (yield* openHost({ rateLimit })).client()
      yield* comfy("GetSystemStats")
      const limited = yield* Effect.flip(comfy("GetSystemStats"))
      assert.isTrue(ComfyError.isTransient(limited))
      assert.deepStrictEqual(
        limited.reason,
        new ComfyError.ErrorStatus({
          status: 429,
          message: "Rate limit exceeded: try again in 1m",
          retryAfterMs: 60_000
        })
      )
      // One that the limit does not name goes through.
      yield* comfy("ListModelFolders")
    }).pipe(Effect.scoped)
  )
})

layer(FakeComfyNode, { buildPerTest: true })("A host's pictures", (test) => {
  test.effect.each([
    [`/images/${picture}`, 200],
    [`/images/${picture}?type=output&subfolder=`, 200],
    [`/images/${picture}?type=nope`, 400],
    [`/images/${picture}?channel=alpha`, 400],
    [`/images/missing.png`, 404],
    ["/previews/none", 404]
  ] as const)("%s answers %i", ([path, status]) =>
    Effect.gen(function* () {
      const answer = yield* (yield* openHost()).send("GET", path, login)
      assert.strictEqual(answer.status, status)
      // A cache on the way keeps no refusal: the picture may be there by the next time.
      assert.strictEqual(answer.headers["cache-control"], status === 200 ? "private, no-cache" : "no-store")
    }).pipe(Effect.scoped)
  )

  test.effect("run no script on the host's origin, though a file may be a page", () =>
    Effect.gen(function* () {
      const { headers } = yield* (yield* openHost()).send("GET", `/images/${picture}`, login)
      assert.strictEqual(headers["content-type"], "image/png")
      assert.strictEqual(headers["content-security-policy"], "sandbox")
      assert.strictEqual(headers["x-content-type-options"], "nosniff")
    }).pipe(Effect.scoped)
  )

  test.effect("come one channel at a time", () =>
    Effect.gen(function* () {
      const colors = yield* (yield* openHost()).send("GET", `/images/${picture}?channel=rgb`, login)
      const decoded = yield* Png.decode(new Uint8Array(yield* colors.arrayBuffer))
      assert.deepStrictEqual(
        Option.map(decoded, ({ mode, samples }) => [mode, ...samples]),
        Option.some(["RGB", 255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255])
      )
    }).pipe(Effect.scoped)
  )

  test.effect("are asked for each time, and sent again only when ComfyUI gave the name to another", () =>
    Effect.gen(function* () {
      const host = yield* openHost()
      const comfy = yield* host.client()
      const upload = (image: Uint8Array) => comfy("UploadImage", { image, filename: "cat.png", overwrite: true })
      const get = (sent: Record<string, string> = {}) =>
        host.send("GET", "/images/cat.png?type=input", { ...login, ...sent })
      yield* upload(FakeComfy.imageBytes)
      const first = yield* get()
      const { etag = "" } = first.headers
      assert.strictEqual(first.headers["cache-control"], "private, no-cache")

      for (const tags of [etag, `W/${etag}`, `"other", ${etag}`]) {
        const same = yield* get({ "if-none-match": tags })
        assert.strictEqual(same.status, 304, tags)
        assert.strictEqual(same.headers["etag"], etag)
        assert.strictEqual(yield* same.text, "")
      }

      const other = Bytes.concat([FakeComfy.imageBytes, new Uint8Array([0])])
      yield* upload(other)
      const changed = yield* get({ "if-none-match": etag })
      assert.strictEqual(changed.status, 200)
      assert.isTrue(Bytes.Equivalence(new Uint8Array(yield* changed.arrayBuffer), other))
    }).pipe(Effect.scoped)
  )

  test.effect("show a prompt while it runs, though its caller wants no previews", () =>
    Effect.gen(function* () {
      const host = yield* openHost()
      const comfy = yield* host.client()
      const promptId = yield* ComfySchema.randomPromptId
      yield* ComfySchema.outputsOf(comfy("Run", { workflow: saving("KSampler"), promptId, previews: false }))
      const preview = yield* host.send("GET", `/previews/${promptId}`, login)
      assert.strictEqual(preview.headers["content-type"], "image/jpeg")
      assert.strictEqual(preview.headers["cache-control"], "no-store")
      assert.isTrue(Bytes.Equivalence(new Uint8Array(yield* preview.arrayBuffer), FakeComfy.previewBytes))
    }).pipe(Effect.scoped)
  )
})

layer(FakeComfyNode)("A host that is built wrong", (test) => {
  test.effect.each([
    ["cookieName", { cookieName: "has space" }],
    ["cookieName", { cookieName: "semi;colon" }],
    ["cookieName", { cookieName: "" }],
    ["maxBodySize", { maxBodySize: 0 }],
    ["maxBodySize", { maxBodySize: -1 }],
    ["allowedOrigins", { allowedOrigins: ["studio.example"] }]
  ] satisfies ReadonlyArray<readonly [string, Partial<ComfyHost.Options>]>)("does not start: %s", ([option, options]) =>
    Effect.gen(function* () {
      const died = yield* defectOf(openHost(options))
      assert.instanceOf(died, ComfyConnection.InvalidOption)
      assert.strictEqual(died.option, option)
    })
  )
})
