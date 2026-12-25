/**
 * The add-on that has a ComfyUI give its memory back and stop when it is idle.
 * It is `effect-comfy-bridge`, which comes with this package, so a ComfyUI
 * started on demand runs single nodes too.
 */
import { Array, Duration, Effect, Option, Path, Result, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"

const name = "effect-comfy-bridge"

/** The add-on's own folder. The one it is in has nothing else, as ComfyUI loads all of that. */
export const folder = Effect.gen(function* () {
  const path = yield* Path.Path
  return yield* Effect.orDie(path.fromFileUrl(new URL(`../../comfyui/${name}`, import.meta.url)))
})

/** Where in the add-on's folder the starter for a folder is, and what has ComfyUI load the add-on. */
export const starter = "on_demand/start.py"
const paths = "on_demand/paths.yaml"

const whitelist = "--whitelist-custom-nodes"

/** ComfyUI's arguments with those that have it load the add-on from `addOn`. */
export const loading = (args: ReadonlyArray<string>, addOn: string): ReadonlyArray<string> => {
  const config = ["--extra-model-paths-config", `${addOn}/${paths}`]
  if (!Array.contains(args, "--disable-all-custom-nodes")) {
    return [...args, ...config]
  }
  // The list it is told to load after all, which has to be one list.
  return Array.contains(args, whitelist)
    ? [...Array.flatMap(args, (arg) => (arg === whitelist ? [arg, name] : [arg])), ...config]
    : [...args, whitelist, name, ...config]
}

/** The same in a container, where the folder is mounted. */
export const mounted = `/effect-comfy/${name}`

/** The variables it reads its times from, in seconds. */
export const times = (
  unloadAfter: Duration.Duration,
  stopAfter: Duration.Duration
): Readonly<Record<string, string>> => ({
  EFFECT_COMFY_UNLOAD_AFTER: `${Duration.toSeconds(unloadAfter)}`,
  EFFECT_COMFY_STOP_AFTER: `${Duration.toSeconds(stopAfter)}`
})

const Greeting = Schema.Struct({ onDemand: Schema.Boolean, stays: Schema.Boolean })

/** What answers at an address: a ComfyUI, or something else. */
export type Answer = { readonly comfyUI: false } | ({ readonly comfyUI: true } & typeof Greeting.Type)

const isOk = ({ status }: HttpClientResponse.HttpClientResponse): boolean => status >= 200 && status < 300

/**
 * Tells the ComfyUI at `baseUrl` that a program is about to use it, which starts
 * its idle times over. Gives none when nothing answers, as while ComfyUI starts:
 * it listens once all its nodes are loaded.
 */
export const greet = Effect.fnUntraced(function* (baseUrl: string) {
  const http = yield* HttpClient.HttpClient
  const answered = yield* Effect.result(
    http.execute(HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post(`${baseUrl}/api/effect_comfy/greet`), {}))
  )
  if (Result.isFailure(answered)) {
    return Option.none<Answer>()
  }
  if (isOk(answered.success)) {
    const greeting = yield* Effect.option(HttpClientResponse.schemaBodyJson(Greeting)(answered.success))
    if (Option.isSome(greeting)) {
      return Option.some<Answer>({ comfyUI: true, ...greeting.value })
    }
  }
  // Without the add-on, or with one from before this route, there is no such
  // address, which ComfyUI's own files at `/` make a 405. Any other answer is of
  // an add-on in trouble. What a ComfyUI is made of is for `ComfyConnection` to check.
  const onDemand = answered.success.status !== 404 && answered.success.status !== 405
  const stats = yield* Effect.option(http.get(`${baseUrl}/api/system_stats`))
  return Option.map(stats, (response): Answer =>
    isOk(response) ? { comfyUI: true, onDemand, stays: true } : { comfyUI: false }
  )
}, Effect.scoped)
