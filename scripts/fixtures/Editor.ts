/**
 * ComfyUI's own editor, open in headless Chrome, as the reference for how a
 * workflow in the editor's format becomes the API format.
 *
 * `toApi` loads a workflow the way File > Open does (`app.loadGraphData`) and
 * returns what the editor would queue (`app.graphToPrompt().output`). Each
 * page is one editor; `layer` keeps a pool of them, so conversions run side
 * by side. `Math.random` and `crypto.randomUUID` are reseeded before each
 * conversion, so a node or a workflow id drawn on load is the same every time,
 * and another for each workflow: the editor keeps widgets' values and links by
 * workflow id, and mixes up two that share one.
 *
 * `fromApi` goes the other way, as dropping an API-format file on the editor
 * does (`app.loadApiJson`), and returns the workflow the editor would save.
 */
import { Context, Duration, Effect, Hash, Layer, Pool, Schedule, Schema, String } from "effect"
import { Conversion } from "../../packages/effect-comfy/test/recorded/Recording.ts"
import { DevTools, DevToolsError, type Page } from "./DevTools.ts"

export class Editor extends Context.Service<
  Editor,
  {
    /** What the editor queues for `workflow`, or the error it throws. */
    readonly toApi: (workflow: unknown) => Effect.Effect<Conversion, DevToolsError>
    /** The workflow the editor saves after opening `prompt`, an API-format workflow. */
    readonly fromApi: (prompt: unknown) => Effect.Effect<unknown, DevToolsError>
  }
>()("scripts/fixtures/Editor") {}

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

// How long a cold editor takes to load its scripts and the node definitions.
const loadTimeout = Duration.minutes(3)

// A small seeded generator (mulberry32) in place of `Math.random`, and ids
// numbered under the workflow's hash in place of `crypto.randomUUID`.
const seedRandom = (json: string) => `
  let seed = 0x9e3779b9;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let uuids = 0;
  crypto.randomUUID = () => "${String.padStart((Hash.string(json) >>> 0).toString(16), 8, "0")}-0000-4000-9000-" + String(++uuids).padStart(12, "0");`

// The output goes through JSON in the page, as the editor sends it when it
// queues (`api.queuePrompt`): DevTools would copy a widget's reactive value,
// a Proxy, as a plain object, a list's items keyed "0", "1", ...
const convert = (json: string) => `(async () => {
  ${seedRandom(json)}
  try {
    await window.app.loadGraphData(${json}, true, false, null);
    const prompt = await window.app.graphToPrompt();
    return { output: JSON.parse(JSON.stringify(prompt.output)) };
  } catch (error) {
    return { error: String(error && error.message || error) };
  }
})()`

const open = (json: string) => `(async () => {
  ${seedRandom(json)}
  await window.app.loadApiJson(${json}, "fixture.json");
  return (window.app.rootGraph ?? window.app.graph).serialize();
})()`

// The editor is ready once its app has a graph and node definitions.
const ready = `!!(window.app && window.app.graph && window.app.graphToPrompt && window.LiteGraph &&
  Object.keys(window.LiteGraph.registered_node_types).length > 0)`

const waitForApp = (page: Page) =>
  page.evaluate(ready, Schema.Boolean).pipe(
    Effect.repeat({ until: (isReady) => isReady, schedule: Schedule.spaced("250 millis") }),
    Effect.timeoutOrElse({
      duration: loadTimeout,
      orElse: () =>
        Effect.fail(
          new DevToolsError({
            method: "load ComfyUI's editor",
            message: `not loaded within ${Duration.format(loadTimeout)}`
          })
        )
    })
  )

/**
 * Editors on `url` (ComfyUI as Chrome reaches it), `pages` at a time.
 */
export const layer = (url: URL, pages: number): Layer.Layer<Editor, never, DevTools> =>
  Layer.effect(
    Editor,
    Effect.gen(function* () {
      const devtools = yield* DevTools
      const pool = yield* Pool.make({
        acquire: Effect.tap(devtools.open(url), (page) => waitForApp(page)),
        size: pages
      })
      // Runs `expression` in whichever editor is free.
      const evaluate = <A>(expression: string, schema: Schema.Decoder<A>) =>
        Effect.scoped(Effect.flatMap(Pool.get(pool), (page) => page.evaluate(expression, schema)))

      const toApi = Effect.fn("Editor.toApi")(function* (workflow: unknown) {
        const json = yield* Effect.orDie(encodeJson(workflow))
        return yield* evaluate(convert(json), Conversion)
      })
      const fromApi = Effect.fn("Editor.fromApi")(function* (prompt: unknown) {
        const json = yield* Effect.orDie(encodeJson(prompt))
        return yield* evaluate(open(json), Schema.Unknown)
      })
      return Editor.of({ toApi, fromApi })
    })
  )
