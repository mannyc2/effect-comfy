/** The user's files, as ComfyUI's `/userdata` and `/v2/userdata` list, read and write them. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Predicate, Schema } from "effect"
import { HttpClientRequest, type UrlParams } from "effect/http"
import { FakeComfy } from "../../../src/testing/index.ts"
import { type Answer, ask, get, post, statusOf } from "./routes.ts"

// A path is sent as one encoded segment.
const fileAt = (path: string) => `/userdata/${encodeURIComponent(path)}`

const upscale = "api/upscale.json"

layer(FakeComfy.layerClient)("GET /userdata", (it) => {
  it.effect.each<readonly [query: UrlParams.Input, answer: Answer]>([
    [{ dir: "workflows" }, [200, ["txt2img.json", "notes.txt"]]],
    // Out of the user's folder and back in by its name; and `glob` passes over `.index.json`.
    [{ dir: "../default/workflows" }, [200, ["txt2img.json", "notes.txt"]]],
    // A file is there, and holds nothing.
    [{ dir: "workflows/txt2img.json" }, [200, []]],
    [{ dir: ".." }, [403, "Invalid directory"]],
    [{ dir: "/etc" }, [403, "Invalid directory"]],
    [{ dir: "nope" }, [404, "Directory not found"]],
    [{}, [400, "Directory not provided"]],
    // aiohttp's `query.get` reads the first of a repeated parameter, and ComfyUI's flags are `.lower() == "true"`.
    [
      [
        ["dir", "workflows"],
        ["dir", "nope"],
        ["recurse", "TRUE"],
        ["recurse", "false"]
      ],
      [200, ["txt2img.json", upscale, "notes.txt"]]
    ],
    [{ dir: "workflows/api", split: "true" }, [200, [["upscale.json", "upscale.json"]]]],
    [
      { dir: "workflows/api", full_info: "True", split: "true" },
      [200, [{ path: "upscale.json", size: 100, modified: 1_764_000_000_250, created: 1_764_000_000_250 }]]
    ]
  ])("answers %j", ([query, answer]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* ask(get("/userdata", query)), answer)
    })
  )
})

const Listing = Schema.Array(Schema.Struct({ path: Schema.String, name: Schema.String, type: Schema.String }))

const inWorkflows = [
  "directory workflows/api",
  "file workflows/.index.json",
  "file workflows/notes.txt",
  "file workflows/txt2img.json",
  "file workflows/api/upscale.json"
]
const everything = ["directory workflows/api", "directory workflows", ...Array.drop(inWorkflows, 1)]

layer(FakeComfy.layerClient)("GET /v2/userdata", (it) => {
  it.effect.each<readonly [query: UrlParams.Input, answer: Answer]>([
    // Folders first, then by name.
    [{}, [200, everything]],
    [{ path: "workflows/.." }, [200, everything]],
    [{ path: "workflows" }, [200, inWorkflows]],
    // ComfyUI decodes the path twice more.
    [{ path: "workflows%252Fapi" }, [200, ["file workflows/api/upscale.json"]]],
    [
      [
        ["path", "workflows/api"],
        ["path", "nope"]
      ],
      [200, ["file workflows/api/upscale.json"]]
    ],
    [{ path: ".." }, [400, "Invalid path requested"]],
    [{ path: "workflows/txt2img.json" }, [400, "Requested path is not a directory"]],
    [{ path: "nope" }, [404, "Requested path not found"]]
  ])("answers %j", ([query, answer]) =>
    Effect.gen(function* () {
      const [status, body] = yield* ask(get("/v2/userdata", query))
      const listed = Predicate.isString(body)
        ? body
        : Array.map(yield* Schema.decodeUnknownEffect(Listing)(body), ({ path, type }) => `${type} ${path}`)
      assert.deepStrictEqual([status, listed], answer)
    })
  )
})

const listed = (path: string) =>
  Effect.flatMap(ask(get("/v2/userdata", { path })), ([, body]) => Schema.decodeUnknownEffect(Listing)(body))

const globbed = (dir: string) => ask(get("/userdata", { dir }))

layer(FakeComfy.layerClient, { buildPerTest: true })("A user's file", (it) => {
  it.effect("is found from inside the user's folder only", () =>
    Effect.gen(function* () {
      const statuses = yield* Effect.forEach(
        ["workflows/../workflows/txt2img.json", "workflows/nope.json", "workflows/../../other/x.json"],
        (path) => statusOf(get(fileAt(path)))
      )
      assert.deepStrictEqual(statuses, [200, 404, 403])
    })
  )

  it.effect("has a path that is decoded once more than the router does", () =>
    Effect.gen(function* () {
      // As recorded from ComfyUI: `%2541` is `%41` in `match_info`, then `A`.
      assert.deepStrictEqual(yield* ask(post("/userdata/workflows%2Fa%2541.json", {})), [200, "workflows/aA.json"])
      // `%252541` is `%2541`, then `%41`, which ComfyUI decodes no more.
      assert.deepStrictEqual(yield* ask(post("/userdata/workflows%2Fb%252541.json", {})), [200, "workflows/b%41.json"])
      assert.strictEqual(yield* statusOf(get("/userdata/workflows%2Fb%252541.json")), 200)
      assert.strictEqual(yield* statusOf(get("/userdata/workflows%2FbA.json")), 404)
    })
  )

  it.effect.each<readonly [query: UrlParams.Input, answer: Answer]>([
    [{}, [200, "workflows/notes.txt"]],
    [
      { full_info: "true" },
      [200, { path: "workflows/notes.txt", size: 100, modified: 1_764_000_000_250, created: 1_764_000_000_250 }]
    ],
    [
      [
        ["overwrite", "false"],
        ["overwrite", "true"]
      ],
      [409, "File already exists"]
    ]
  ])("that is there already is written with %j", ([query, answer]) =>
    Effect.gen(function* () {
      const request = HttpClientRequest.setUrlParams(post(fileAt("workflows/notes.txt"), {}), query)
      assert.deepStrictEqual(yield* ask(request), answer)
    })
  )

  it.effect("makes the folders it is in, each listed once, which stay when it goes", () =>
    Effect.gen(function* () {
      yield* Effect.forEach(["nested/b/c.json", "nested/d.json"], (path) => ask(post(fileAt(path), {})))
      assert.deepStrictEqual(
        Array.map(yield* listed("nested"), ({ name, path, type }) => [type, name, path]),
        [
          ["directory", "b", "nested/b"],
          ["file", "c.json", "nested/b/c.json"],
          ["file", "d.json", "nested/d.json"]
        ]
      )
      assert.strictEqual(yield* statusOf(HttpClientRequest.delete(fileAt("nested/b/c.json"))), 204)
      assert.deepStrictEqual(yield* listed("nested/b"), [])
    })
  )

  it.effect("is looked for in a folder ComfyUI makes to look, all but the last", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* globbed("made/deeper"), [404, "Directory not found"])
      assert.deepStrictEqual(yield* globbed("made"), [200, []])
    })
  )
})
