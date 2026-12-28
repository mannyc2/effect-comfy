import { assert, layer } from "@effect/vitest"
import { Array, Config, Console, Effect, FileSystem, Layer, Option, Order, Schema, Stdio, Stream, String } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Samples } from "effect-comfy/testing"
import { ApiWorkflow, NodeSpec } from "effect-comfy/workflow"
import { FetchHttpClient, HttpClient, HttpRouter, HttpServerResponse } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { TestClock } from "effect/testing"

import { DidNotLoad } from "../../src/app/chunk.ts"
import { page } from "../../src/program/browser.ts"
import { Contents, contentsAt } from "../../src/program/comfy.ts"
import { lineMark } from "../../src/program/forPage.ts"
import { Ask, Output, Seen } from "../../src/program/Output.ts"
import { createServer, NodeHttpServer, NodeServices, NodeSocket } from "../../src/program/platform.ts"
import { Module, type Part, partOf, play, Site, type Start } from "../../src/program/play.ts"
import { managed, serve } from "../../src/program/server.ts"

const bytesOf = (text: string) => new TextEncoder().encode(text)

/** What the site has for a program: ComfyUI's classes and models, and at any other address a file of its own. */
const layerSite = Layer.effect(
  Site,
  Effect.gen(function* () {
    const classes = yield* Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(Samples.objectInfo)
    const contents = yield* Schema.encodeEffect(Schema.fromJsonString(Contents))({
      classes,
      models: { checkpoints: ["v1-5-pruned-emaonly.safetensors"] },
      saved: {},
      input: {}
    })
    return Site.of({ bytes: (address) => Effect.succeed(bytesOf(address === contentsAt ? contents : address)) })
  })
)

const near = "127.0.0.1:8188"
const Calls = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)
const Comfy = ComfyClient.layer({ baseUrl: new URL(`http://${near}`) }).pipe(Layer.provideMerge(Calls))

/** The programs here end as the site's do, with the layers that they need. */
const program = <A, E, R>(main: Effect.Effect<A, E, R>) => Effect.provide(main, [Comfy, NodeServices.layer])

const isModule = Schema.is(Module)
/** As the module that `forPage` makes gives it, which doesn't say what it needs of the page. */
const part = (main: unknown, env: Part["env"] = {}): Part => {
  const module = { make: () => main }
  return isModule(module) ? partOf(module, env) : { main: Effect.die("There is always a make"), env }
}

/** All that a program did, on a clock that skips ahead. */
const recorded = (own: Part, start: Partial<Omit<Start, keyof Part>> = {}) =>
  Effect.raceFirst(
    Stream.runCollect(play({ beside: [], files: [], ...start, ...own })),
    Effect.forever(TestClock.adjust("10 millis"))
  )

const at = (line: number) => ({ [lineMark]: line })

/** What it says of itself, without the steps of a sampler. */
const wordsOf = (outputs: ReadonlyArray<Output>): ReadonlyArray<string> =>
  Array.getSomes(
    Array.map(outputs, (output) =>
      Output.match(output, {
        Began: () => Option.some("began"),
        Shown: () => Option.none(),
        Printed: ({ isCaller, isError, line, text }) =>
          Option.some(
            `${isCaller === true ? "caller" : (line ?? "nowhere")}${isError === true ? " (error)" : ""}: ${text}`
          ),
        Saved: ({ href, line, path, text }) => Option.some(`${line} saved ${path}: ${href ?? text}`),
        Took: ({ kept, picture }) => Option.some(`took it for ${picture}, has ${Array.join(kept, " ")}`),
        Worked: ({ node }) => Option.some(node === undefined ? "done" : `at ${node.name}, a ${node.type}`),
        Stepped: () => Option.none(),
        Queued: () => Option.none(),
        Asked: () => Option.none(),
        Answered: () => Option.none(),
        Unanswered: () => Option.none(),
        Knocked: () => Option.none(),
        Cut: (cut) => Option.some(`cut ${cut.server} at ${cut.at}`),
        Joined: (joined) => Option.some(`joined ${joined.server} at ${joined.at}`),
        Stopped: (stopped) => Option.some(`${stopped.by} at ${stopped.at}`),
        Started: (started) => Option.some(`started at ${started.at}`),
        Ended: () => Option.some("ended")
      })
    )
  )

const patched = (patches: Parameters<typeof ApiWorkflow.patch>[1]) =>
  Effect.fromResult(ApiWorkflow.patch(Samples.txt2img, patches))

const run = Effect.fnUntraced(function* (workflow: ApiWorkflow.ApiWorkflow) {
  const comfy = yield* ComfyClient.ComfyClient
  return ComfySchema.imagesOf(yield* ComfySchema.outputsOf(comfy("Run", { workflow })))
})

const sized = (width: number, height: number) =>
  Effect.flatMap(patched({ "5": { inputs: { width, height } } }), (each) => run(each))
const tagOf = <A, E extends { readonly _tag: string }, R>(tried: Effect.Effect<A, E, R>) =>
  Effect.match(tried, { onFailure: ({ _tag: tag }) => tag, onSuccess: () => "made" })
const printed = (outputs: ReadonlyArray<Output>): ReadonlyArray<string> =>
  Array.map(
    Array.filter(outputs, (each) => Output.guards.Printed(each)),
    ({ text }) => text
  )

const countOf = (outputs: ReadonlyArray<Output>, is: (output: Output) => boolean): number =>
  Array.filter(outputs, (each) => is(each)).length

/** Runs under an id that it keeps in a file, as a program does that can be started again. */
const kept = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  const isAgain = yield* fs.exists("id.txt")
  yield* isAgain ? Effect.void : fs.writeFileString("id.txt", yield* ComfySchema.randomPromptId)
  const promptId = yield* Schema.decodeEffect(ComfySchema.NewPromptId)(yield* fs.readFileString("id.txt"))
  yield* Console.log(at(1), isAgain ? "again" : "first")
  const outputs = yield* ComfySchema.outputsOf(comfy("Run", { workflow: Samples.txt2img, promptId }))
  yield* Console.log(at(2), ComfySchema.imagesOf(outputs).length)
}).pipe(Effect.onInterrupt(() => Console.log(at(3), "cleaned up")))

/** A server that says hello with the token of its environment. */
const server = Effect.gen(function* () {
  const token = yield* Config.String("TOKEN")
  const routes = HttpRouter.add("GET", "/hello", HttpServerResponse.text(`hello ${token}`))
  const served = HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }).pipe(
    Layer.provide(NodeHttpServer.layer(createServer(), { port: 8300 }))
  )
  return yield* Layer.effectDiscard(Console.log(at(3), "listens")).pipe(Layer.provideMerge(served), Layer.launch)
})
const caller = program(
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const token = yield* Effect.option(Config.String("TOKEN"))
    const response = yield* client.get("http://127.0.0.1:8300/hello")
    yield* Console.log(at(9), yield* response.text, Option.isSome(token))
  })
)

/** One that answers what it hears on its standard input, until that ends. */
const echo = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  yield* stdio.stdin.pipe(
    Stream.decodeText(),
    Stream.map((text) => `you said ${text}`),
    Stream.run(stdio.stdout())
  )
})
const asks = program(
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const { exitCode, stdin, stdout } = yield* spawner.spawn(
        ChildProcess.make("node", ["echo.ts"], { forceKillAfter: "1 second" })
      )
      yield* Stream.run(Stream.make(bytesOf("hello")), stdin)
      const heard = yield* Stream.mkString(Stream.decodeText(stdout))
      yield* Console.log(at(5), heard, yield* exitCode)
      yield* fs.writeFileString("@line 6 heard.txt", heard)
    })
  )
)

const runtime = managed(Comfy)
/** A site with a route that has ComfyUI make a picture, and one that sends it. */
const route = serve("/api/picture", {
  POST: (request) =>
    // oxlint-disable-next-line effect/noEffectRunInTests -- a web framework calls it, and wants a promise
    runtime.runPromise(
      Effect.map(run(Samples.txt2img), ([image]) => new Response(image?.filename)),
      { signal: request.signal }
    ),
  GET: (request) =>
    // oxlint-disable-next-line effect/noEffectRunInTests -- as above
    runtime.runPromise(
      Effect.gen(function* () {
        const comfy = yield* ComfyClient.ComfyClient
        const filename = new URL(request.url).searchParams.get("name") ?? ""
        const bytes = yield* comfy("GetImage", { filename, subfolder: "", type: "output" })
        return HttpServerResponse.toWeb(HttpServerResponse.uint8Array(bytes))
      })
    )
})

/** The script of a page of that site, as `forPage` has it find what a browser gives it. */
const script = () => {
  const { document, fetch, main } = page()
  const words = document.createElement("input")
  const paint = document.createElement("button")
  const stop = document.createElement("button")
  const note = document.createElement("p")
  const picture = document.createElement("img")
  paint.textContent = "Paint"
  stop.textContent = "Stop"
  document.body.append(words, paint, stop, note, picture)
  const asked = new AbortController()
  stop.addEventListener("click", () => asked.abort())
  // oxlint-disable-next-line effecttsgo/async-function -- as the script of a page is written
  paint.addEventListener("click", async () => {
    paint.disabled = true
    // oxlint-disable-next-line effect/noTryCatch -- and this
    try {
      const response = await fetch("/api/picture", { method: "POST", body: `${words.value}`, signal: asked.signal })
      picture.src = `/api/picture?name=${await response.text()}`
      note.textContent = "made"
    } catch {
      note.textContent = "stopped"
    }
  })
  return main
}

/** What a page looks like each time that it changed, in a few words. */
const looksOf = (outputs: ReadonlyArray<Output>): ReadonlyArray<string> =>
  Array.map(
    Array.filter(outputs, (each) => Output.guards.Shown(each)),
    ({ page: parts }) =>
      Array.join(
        Array.map(parts, (element) =>
          Seen.match(element, {
            Field: ({ value }) => `[${value}]`,
            Button: ({ isOff, text }) => (isOff === true ? `(${text})` : text),
            Bar: ({ value }) => `${value}`,
            Words: ({ text }) => text,
            Picture: ({ href, isBroken }) => (isBroken === true ? "broken" : (href ?? "-"))
          })
        ),
        " "
      )
  )

layer(layerSite)("play", (it) => {
  it.effect("tells what a program does as it does it", () =>
    Effect.gen(function* () {
      const main = Effect.gen(function* () {
        const comfy = yield* ComfyClient.ComfyClient
        const fs = yield* FileSystem.FileSystem
        yield* Console.log(at(1), "a fox", { steps: 20 })
        for (const image of yield* run(Samples.txt2img)) {
          yield* fs.writeFile(`@line 4 ${image.filename}`, yield* comfy("GetImage", image))
        }
        yield* Console.error(at(6), "done")
      })
      const outputs = yield* recorded(part(program(main)))
      assert.deepStrictEqual(wordsOf(outputs), [
        "began",
        "1: a fox { steps: 20 }",
        "took it for /pictures/storm.webp, has ",
        "at CheckpointLoaderSimple, a MODEL",
        "at CLIPTextEncode, a CONDITIONING",
        "at CLIPTextEncode, a CONDITIONING",
        "at EmptyLatentImage, a LATENT",
        "at KSampler, a LATENT",
        "at VAEDecode, a IMAGE",
        "at SaveImage, a *",
        "done",
        "4 saved ComfyUI_00001_.png: /pictures/storm.webp",
        "6 (error): done",
        "ended"
      ])
      const steps = Array.filter(outputs, (each) => Output.guards.Stepped(each))
      assert.deepStrictEqual(
        Array.map(steps, ({ step, steps: of }) => [step, of]),
        Array.makeBy(20, (index) => [index + 1, 20])
      )
      const times = Array.map(outputs, (each) => each.at)
      assert.deepStrictEqual(times, Array.sort(times, Order.Number))
    })
  )

  it.effect("has a ComfyUI that doesn't run a node again whose inputs are the same", () =>
    Effect.gen(function* () {
      const main = Effect.gen(function* () {
        yield* run(Samples.txt2img)
        const again = yield* run(Samples.txt2img)
        const seeded = yield* run(yield* patched({ "3": { inputs: { seed: 7 } } }))
        yield* Console.log(again[0]?.filename, seeded[0]?.filename)
      })
      const words = wordsOf(yield* recorded(part(program(main))))
      const [, same, seeded] = Array.filter(words, (each) => String.startsWith(each, "took"))
      assert.strictEqual(same, "took it for /pictures/storm.webp, has 3 4 5 6 7 8 9")
      assert.strictEqual(seeded, "took it for /pictures/storm.webp, has 4 5 6 7")
      assert.include(words, "nowhere: ComfyUI_00001_.png ComfyUI_00002_.png")
    })
  )

  it.effect("runs out of memory as a card would: for good, or until the models are out of it", () =>
    Effect.gen(function* () {
      const main = Effect.gen(function* () {
        const comfy = yield* ComfyClient.ComfyClient
        yield* Console.log("too large", yield* tagOf(sized(2560, 2048)))
        yield* Console.log("large", yield* tagOf(sized(2048, 1536)))
        yield* comfy("FreeMemory", { unloadModels: true, freeMemory: true })
        yield* Console.log("freed", yield* tagOf(sized(2048, 1536)))
      })
      assert.deepStrictEqual(printed(yield* recorded(part(program(main)))), [
        "too large RunFailed",
        "large RunFailed",
        "freed made"
      ])
    })
  )

  it.effect("has a program go on when its server is away for a while", () =>
    Effect.gen(function* () {
      const main = Effect.flatMap(run(Samples.txt2img), (images) => Console.log(at(2), images.length))
      const outputs = yield* recorded(part(program(main)), {
        away: [{ host: near, from: 1500, to: Option.some(3200), restarts: false }]
      })
      const words = wordsOf(outputs)
      assert.include(words, `cut ${near} at 1500`)
      assert.include(words, `joined ${near} at 3200`)
      assert.deepStrictEqual(Array.takeRight(words, 2), ["2: 1", "ended"])
      assert.lengthOf(
        Array.filter(outputs, (each) => Output.guards.Took(each)),
        1
      )
    })
  )

  it.effect("has a server come back from a restart with nothing of what it had", () =>
    Effect.gen(function* () {
      const main = Effect.gen(function* () {
        yield* Console.log(yield* tagOf(run(Samples.txt2img)))
        yield* Console.log(yield* tagOf(run(Samples.txt2img)))
      })
      const outputs = yield* recorded(part(program(main)), {
        away: [{ host: near, from: 1500, to: Option.some(2500), restarts: true }]
      })
      assert.deepStrictEqual(printed(outputs), ["PromptNotFound", "made"])
      assert.isTrue(Array.some(outputs, (each) => Output.guards.Cut(each) && each.restarts === true))
      const [, second] = Array.filter(outputs, (each) => Output.guards.Took(each))
      assert.deepStrictEqual(second?.kept, [])
      assert.strictEqual(
        countOf(outputs, (each) => each.at > 1500 && each.at < 2500 && Output.guards.Worked(each)),
        0
      )
    })
  )

  it.effect("starts a program again that was killed, with the files that it wrote, and ComfyUI goes on meanwhile", () =>
    Effect.gen(function* () {
      const outputs = yield* recorded(part(program(kept)), {
        hasTalk: true,
        stop: { by: "kill", at: 1000, again: 2000 }
      })
      const words = Array.filter(wordsOf(outputs), (each) => /^(?:\d|kill|started)/.test(each))
      assert.deepStrictEqual(words, ["1: first", "kill at 1000", "started at 2000", "1: again", "2: 1"])
      assert.strictEqual(
        countOf(outputs, (each) => Output.guards.Took(each)),
        1
      )
      // It was gone, so it asked nothing.
      assert.strictEqual(
        countOf(outputs, (each) => each.at > 1000 && each.at < 2000 && Output.guards.Asked(each)),
        0
      )
    })
  )

  it.effect("lets a program clean up that someone stops with Ctrl+C", () =>
    Effect.gen(function* () {
      const outputs = yield* recorded(part(program(kept)), { stop: { by: "ctrl-c", at: 1000, again: 2000 } })
      const words = Array.filter(wordsOf(outputs), (each) => /^(?:\d|ctrl|started)/.test(each))
      assert.deepStrictEqual(words, [
        "1: first",
        "ctrl-c at 1000",
        "3: cleaned up",
        "started at 2000",
        "1: again",
        "2: 1"
      ])
      // The library stops the prompt with it, and the next try queues it again.
      assert.strictEqual(
        countOf(outputs, (each) => Output.guards.Queued(each)),
        2
      )
    })
  )

  it.effect("says what a program ends with when it fails", () =>
    Effect.gen(function* () {
      const main = Effect.flatMap(HttpClient.HttpClient, (client) => client.get(`http://${near}/queue`))
      const problems: Array<string> = []
      const outputs = yield* recorded(part(program(main)), {
        away: [{ host: near, from: 0, to: Option.none(), restarts: false }],
        onFailed: (problem) => problems.push(problem)
      })
      const words = wordsOf(outputs)
      assert.deepStrictEqual(
        Array.map(problems, (problem) => `nowhere (error): ${problem}`),
        Array.drop(Array.take(words, 3), 2)
      )
      assert.deepStrictEqual(Array.take(words, 2), ["began", `cut ${near} at 0`])
      assert.match(words[2] ?? "", /^nowhere \(error\): HttpClientError: Transport error/)
      assert.strictEqual(words[3], "ended")
    })
  )

  it.effect("ends without a word of its own when the site has no such picture", () =>
    Effect.gen(function* () {
      const { bytes } = yield* Site
      const outputs: Array<Output> = []
      const error = yield* play({ beside: [], files: [], ...part(program(run(Samples.txt2img))) }).pipe(
        Stream.runForEach((each) => Effect.sync(() => outputs.push(each))),
        Effect.raceFirst(Effect.forever(TestClock.adjust("10 millis"))),
        Effect.provideService(Site, {
          bytes: (address) =>
            address === contentsAt ? bytes(address) : Effect.fail(new DidNotLoad({ cause: "offline" }))
        }),
        Effect.flip
      )
      assert.strictEqual(error.message, "This part of the page did not load. Load the page again.")
      assert.deepStrictEqual(wordsOf(outputs), ["began"])
    })
  )

  it.effect("has nothing to say of a program that was stopped, or that is done", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(wordsOf(yield* recorded(part(Effect.interrupt))), ["began", "ended"])
      assert.deepStrictEqual(wordsOf(yield* recorded(part(Effect.void))), ["began", "ended"])
    })
  )

  it.effect("gives a program its environment and its files", () =>
    Effect.gen(function* () {
      const main = Effect.gen(function* () {
        const stdio = yield* Stdio.Stdio
        const fs = yield* FileSystem.FileSystem
        yield* Console.log(yield* Config.String("GREETING"))
        yield* Console.log(yield* fs.readFileString("in/boat.json"))
        yield* Stream.run(Stream.make("\u{1b}[32mgreen\u{1b}[0m\n"), stdio.stdout())
      })
      const outputs = yield* recorded(part(program(main), { GREETING: "hello" }), {
        files: [["in/boat.json", "/data/files/boat.json"]]
      })
      assert.deepStrictEqual(wordsOf(outputs), [
        "began",
        "nowhere: hello",
        "nowhere: /data/files/boat.json",
        "nowhere: green",
        "ended"
      ])
    })
  )

  it.effect("has done with a server when the one that calls it has", () =>
    Effect.gen(function* () {
      const outputs = yield* recorded(part(server, { TOKEN: "you" }), { caller: part(caller) })
      assert.deepStrictEqual(wordsOf(outputs), ["began", "3: listens", "caller: hello you false", "ended"])
    })
  )

  it.effect("says of a file that the caller wrote which it is, and no line of the server for it", () =>
    Effect.gen(function* () {
      const writing = Effect.flatMap(FileSystem.FileSystem, (fs) => fs.writeFileString("@line 4 hello.txt", "hello"))
      const outputs = yield* recorded(part(server, { TOKEN: "you" }), { caller: part(program(writing)) })
      assert.deepStrictEqual(wordsOf(outputs), ["began", "3: listens", "undefined saved hello.txt: hello", "ended"])
    })
  )

  it.effect("says why a server failed, whose caller only knows that it isn't there", () =>
    Effect.gen(function* () {
      const words = wordsOf(yield* recorded(part(server), { caller: part(caller) }))
      assert.lengthOf(words, 3)
      assert.match(words[1] ?? "", /^nowhere \(error\): ConfigError: .*TOKEN/s)
    })
  )

  it.effect("doesn't tell what a program says that only runs beside it", () =>
    Effect.gen(function* () {
      const outputs = yield* recorded(part(caller), { beside: [part(server, { TOKEN: "me" })] })
      assert.deepStrictEqual(wordsOf(outputs), ["began", "9: hello me false", "ended"])
    })
  )

  it.effect("lets one program start another by its file, and talk to it over standard input and output", () =>
    Effect.gen(function* () {
      const echoing = { ...part(echo), file: "echo.ts" }
      assert.deepStrictEqual(wordsOf(yield* recorded(part(asks), { beside: [echoing] })), [
        "began",
        "5: you said hello 0",
        "6 saved heard.txt: you said hello",
        "ended"
      ])
      // The lines of the one that calls are in a file that isn't shown.
      assert.deepStrictEqual(wordsOf(yield* recorded(echoing, { caller: part(asks) })), [
        "began",
        "caller: you said hello 0",
        "undefined saved heard.txt: you said hello",
        "ended"
      ])
    })
  )

  it.effect("shows a web page to someone who uses it, and the site that it calls", () =>
    Effect.gen(function* () {
      const visit = { words: "a storm", pause: 100, presses: [{ button: "Paint", after: 0 }] }
      const outputs = yield* recorded(part(script()), { beside: [part(route)], visit })
      assert.deepStrictEqual(looksOf(outputs), [
        "[] Paint Stop  -",
        "[a storm] Paint Stop  -",
        "[a storm] (Paint) Stop  -",
        "[a storm] (Paint) Stop made -",
        "[a storm] (Paint) Stop made /pictures/storm.webp"
      ])
    })
  )

  it.effect("has ComfyUI stop when someone gives up in the page", () =>
    Effect.gen(function* () {
      const visit = {
        words: "a storm",
        pause: 0,
        presses: [
          { button: "Paint", after: 0 },
          { button: "Stop", after: 1500 },
          // The page has no such button. This only keeps it open for as long as the run would take.
          { button: "Nothing", after: 4000 }
        ]
      }
      const outputs = yield* recorded(part(route), { caller: part(script()), visit, hasTalk: true })
      assert.deepStrictEqual(Array.last(looksOf(outputs)), Option.some("[a storm] (Paint) Stop stopped -"))
      assert.isTrue(Array.some(outputs, (each) => Output.guards.Took(each)))
      assert.isTrue(Array.some(outputs, (each) => Output.guards.Asked(each) && Ask.guards.Stop(each.ask)))
      assert.isFalse(Array.some(outputs, (each) => Output.guards.Worked(each) && each.node?.name === "SaveImage"))
    })
  )
})
