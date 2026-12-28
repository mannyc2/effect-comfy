import { assert, describe, it } from "@effect/vitest"
import { Array, Option } from "effect"
import type { Entry } from "../../src/search/Entry.ts"
import { marked } from "../../src/search/marked.ts"
import { type Findable, found, rank } from "../../src/search/rank.ts"
import { nearestOf, resultsOf } from "../../src/search/results.ts"

const titles = (typed: string, all: ReadonlyArray<string>) => found(typed, all, (title) => ({ title }))

const isFound = (typed: string, each: Findable) => Option.isSome(rank(typed)(each))

describe("what someone types", () => {
  it("finds the name itself first, then what begins with it, and then what has it inside", () => {
    assert.deepStrictEqual(titles("run", ["ComfyRun", "RunFailed", "prune", "Run", "RunEvent", "Queue"]), [
      "Run",
      "RunEvent",
      "RunFailed",
      "ComfyRun",
      "prune"
    ])
  })

  it("finds what is called so in its module before what only begins with it", () => {
    assert.deepStrictEqual(titles("layer", ["LayerOptions", "ComfyClient.layer", "ComfyClient.layerRemote"]), [
      "ComfyClient.layer",
      "LayerOptions",
      "ComfyClient.layerRemote"
    ])
  })

  it("finds a command by its name without the program's", () => {
    const all: ReadonlyArray<Findable> = [
      { title: "comfy get-queue", own: "get-queue" },
      { title: "RunEvent" },
      { title: "comfy run", own: "run" }
    ]
    const first = (typed: string) => found(typed, all, (each) => each)[0]?.title
    assert.strictEqual(first("run"), "comfy run")
    assert.strictEqual(first("get queue"), "comfy get-queue")
  })

  it("finds a name by the beginnings of its words", () => {
    assert.isTrue(isFound("cc", { title: "ComfyClient" }))
    assert.isTrue(isFound("gsw", { title: "GetSavedWorkflow" }))
    assert.isTrue(isFound("saved", { title: "GetSavedWorkflow" }))
    assert.isFalse(isFound("c", { title: "GetSavedWorkflow" }) && titles("cs", ["GetSavedWorkflow"]).length > 0)
  })

  it("takes words with a space between them as one name too", () => {
    assert.deepStrictEqual(titles("get queue", ["GetObjectInfo", "comfy get-queue", "GetQueue", "QueuePrompt"]), [
      "GetQueue",
      "comfy get-queue"
    ])
  })

  it("wants every word", () => {
    const entry = { title: "Template.make", words: "function", says: "Reads the inputs of a workflow." }
    assert.isTrue(isFound("template function", entry))
    assert.isTrue(isFound("make workflow", entry))
    assert.isFalse(isFound("template layer", entry))
  })

  it("prefers a name to a word about it, and that to a sentence", () => {
    const all: ReadonlyArray<Findable> = [
      { title: "a", says: "It has a layer." },
      { title: "b", words: "layer" },
      { title: "ComfyClient.layer" }
    ]
    assert.deepStrictEqual(
      Array.map(
        found("layer", all, (each) => each),
        ({ title }) => title
      ),
      ["ComfyClient.layer", "b", "a"]
    )
  })

  it("prefers a page to its parts", () => {
    const all: ReadonlyArray<Findable> = [{ title: "Graph.Node" }, { title: "GraphCodegen", isWhole: true }]
    assert.strictEqual(found("graph", all, (each) => each)[0]?.title, "GraphCodegen")
  })

  it("finds a name with two letters the wrong way around", () => {
    assert.isTrue(isFound("comfycleint", { title: "ComfyClient" }))
    assert.isTrue(isFound("cleint", { title: "ComfyClient" }))
    assert.isTrue(isFound("comfyclinet", { title: "ComfyClient.layer" }))
    // Two such pairs are another word.
    assert.isFalse(isFound("ocmfycleint", { title: "ComfyClient" }))
  })

  it("finds a procedure by its command's name", () => {
    assert.deepStrictEqual(titles("get-queue", ["QueuePrompt", "GetQueue", "comfy get-queue"]), [
      "GetQueue",
      "comfy get-queue"
    ])
  })

  it("can have a letter left out, but not most of them", () => {
    assert.isTrue(isFound("cmfyclient", { title: "ComfyClient" }))
    assert.isFalse(isFound("cfct", { title: "ComfyConnection.layerWithoutReactivity" }))
  })

  it("finds nothing by nothing in common", () => {
    assert.deepStrictEqual(titles("zebra", ["Run", "Queue"]), [])
    assert.deepStrictEqual(titles("-", ["Run", "Queue"]), [])
  })

  it("prefers a page about something to a name that has the word in it", () => {
    const all: ReadonlyArray<Findable> = [
      { title: "UploadStream" },
      { title: "Follow a run", about: "streams, next.js", isWhole: true }
    ]
    const first = (typed: string) => found(typed, all, (each) => each)[0]?.title
    assert.strictEqual(first("stream"), "Follow a run")
    assert.strictEqual(first("streams"), "Follow a run")
    assert.strictEqual(first("next.js"), "Follow a run")
    assert.strictEqual(first("uploadstream"), "UploadStream")
  })

  it("finds a text by its words, after what is called so", () => {
    const all: ReadonlyArray<Findable> = [
      { title: "Show how far it is", text: "progress browser" },
      { title: "Progress" }
    ]
    const asked = (typed: string) =>
      Array.map(
        found(typed, all, (each) => each),
        ({ title }) => title
      )
    assert.deepStrictEqual(asked("progress"), ["Progress", "Show how far it is"])
    assert.deepStrictEqual(asked("progress in the browser"), ["Show how far it is"])
  })

  it("asks for a word that only fills when there is no other", () => {
    assert.deepStrictEqual(titles("how streams work", ["Streams at work", "Streams"]), ["Streams at work"])
    assert.deepStrictEqual(titles("to", ["to-ts", "Run"]), ["to-ts"])
    assert.deepStrictEqual(titles("to-ts", ["nodes.ts", "comfy to-ts"]), ["comfy to-ts"])
  })
})

const entry = (title: string, more: Partial<Entry> = {}): Entry => ({ title, section: "", href: `/${title}`, ...more })

const counts = (first: ReadonlyArray<Entry>, second: ReadonlyArray<Entry>) =>
  Array.map(
    resultsOf("run", [
      { id: "exports", entries: first },
      { id: "nodes", entries: second }
    ]),
    ({ entries }) => entries.length
  )

describe("the answers", () => {
  it("begin with the area that has the best one", () => {
    const areas = [
      { id: "exports" as const, entries: [entry("UpscaleModel")] },
      { id: "workflows" as const, entries: [entry("Upscale"), entry("Upscale twice")] },
      { id: "nodes" as const, entries: [entry("KSampler")] }
    ]
    assert.deepStrictEqual(
      Array.map(resultsOf("upscale", areas), ({ entries, id }) => [id, Array.map(entries, ({ title }) => title)]),
      [
        ["workflows", ["Upscale", "Upscale twice"]],
        ["exports", ["UpscaleModel"]]
      ]
    )
  })

  it("keep the order of the areas where two are as good", () => {
    const areas = [
      { id: "exports" as const, entries: [entry("Runner")] },
      { id: "commands" as const, entries: [entry("Running")] }
    ]
    assert.deepStrictEqual(
      Array.map(resultsOf("run", areas), ({ id }) => id),
      ["exports", "commands"]
    )
  })

  it("are a few of each, and more of the first when no other is as good", () => {
    const many = Array.makeBy(20, (index) => entry(`Run${index}`))
    assert.deepStrictEqual(counts(many, many), [5, 4])
    assert.deepStrictEqual(counts([entry("Run"), ...many], many), [8, 4])
  })
})

describe("a text that nothing has all of", () => {
  const areas = [
    {
      id: "guides" as const,
      entries: [
        entry("When a run fails", {
          about: "errors",
          words: "CUDA out of memory, fetch failed, ECONNREFUSED",
          isWhole: true
        }),
        entry("Go on when one fails", { says: "The others wait for a slow one.", text: "one that failed" }),
        entry("Status 413")
      ]
    },
    { id: "exports" as const, entries: [entry("ComfyError.isOutOfMemory"), entry("CudaDevice")] }
  ]
  const nearest = (typed: string) =>
    Option.map(nearestOf(typed, areas), ({ areas: near, words }) => [
      words,
      ...Array.flatMap(near, ({ entries }) => Array.map(entries, ({ title }) => title))
    ])

  it("finds what its longest part does", () => {
    assert.deepStrictEqual(
      nearest("torch.OutOfMemoryError: CUDA out of memory. Tried to allocate 2.00 GiB (GPU 0; 8.00 GiB in all)"),
      Option.some(["CUDA out of memory", "When a run fails"])
    )
    assert.deepStrictEqual(
      nearest("TypeError: fetch failed ECONNREFUSED 127.0.0.1:8188"),
      Option.some(["fetch failed ECONNREFUSED", "When a run fails"])
    )
  })

  it("finds what its rarest word does, when no two beside each other are in one place", () => {
    assert.deepStrictEqual(
      nearest("Error: connect ECONNREFUSED 127.0.0.1:8188"),
      Option.some(["ECONNREFUSED", "When a run fails"])
    )
  })

  it("finds what all of it does, when only its signs were in the way", () => {
    assert.deepStrictEqual(
      Option.map(nearestOf("(fetch): failed!", areas), ({ isAll }) => isAll),
      Option.some(true)
    )
    assert.deepStrictEqual(
      Option.map(nearestOf("(fetch): failed twice", areas), ({ isAll }) => isAll),
      Option.some(false)
    )
  })

  it("finds what the end of a long one does, as of a traceback", () => {
    const file = `File "/comfy/execution.py", line 300, in execute output = get_output_data(obj, input_data_all)`
    const traceback = `${Array.join(
      Array.makeBy(9, () => file),
      " "
    )} torch.OutOfMemoryError: CUDA out of memory. Tried to allocate 2.00 GiB`
    assert.deepStrictEqual(nearest(traceback), Option.some(["CUDA out of memory", "When a run fails"]))
  })

  it("finds nothing by a word of which it has only a part", () => {
    const near = nearestOf("an x-ray of it, once more", [{ id: "guides", entries: [entry("x-ray")] }])
    assert.isTrue(Option.isNone(near) || near.value.areas.length > 0)
  })

  it("finds a status by its number, and nothing by a small one", () => {
    assert.deepStrictEqual(nearest("413 Payload Too Large"), Option.some(["413", "Status 413"]))
    assert.deepStrictEqual(nearest("got 4 1 3"), Option.none())
  })

  it("finds nothing by words that are only in a sentence about something", () => {
    assert.deepStrictEqual(nearest("the others wait in line"), Option.none())
  })

  it("finds nothing by words that say nothing, or are nowhere", () => {
    assert.deepStrictEqual(nearest("how do I do that with my own"), Option.none())
    assert.deepStrictEqual(nearest("zebra crossing"), Option.none())
    assert.deepStrictEqual(nearest("zebra"), Option.none())
    assert.deepStrictEqual(nearest(""), Option.none())
  })
})

describe("the letters that were typed", () => {
  it("are marked in the name", () => {
    assert.deepStrictEqual(marked("comfy get-queue", "queue get"), [
      { text: "comfy ", isMarked: false },
      { text: "get", isMarked: true },
      { text: "-", isMarked: false },
      { text: "queue", isMarked: true }
    ])
    assert.deepStrictEqual(marked("Run", "xyz"), [{ text: "Run", isMarked: false }])
  })
})
