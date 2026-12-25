/**
 * Which ComfyUI the commands use: the one at an address, or one on this computer
 * that they start when they need it, as the file `COMFY_LOCAL` names says.
 */
import { type Config, Duration, Effect, Option, Path, Predicate, Schema, String } from "effect"
import { CliError, type Command, Primitive } from "effect/cli"
import { LocalComfy } from "effect-comfy/local"
import { comfyLocal, comfyUrl } from "./config.ts"

const Time = Schema.DurationFromString.check(
  Schema.makeFilter((time) => (Duration.isFinite(time) && Duration.isPositive(time)) || "must be longer than zero")
)

const shared = {
  port: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))),
  unloadAfter: Schema.optional(Time),
  stopAfter: Schema.optional(Time),
  startTimeout: Schema.optional(Time)
}

const Args = Schema.optional(Schema.Array(Schema.String))

const DockerFile = Schema.Struct({
  docker: Schema.Struct({ image: Schema.NonEmptyString, options: Args, args: Args }),
  ...shared
})

const FolderFile = Schema.Struct({
  folder: Schema.Struct({ path: Schema.NonEmptyString, python: Schema.optional(Schema.NonEmptyString), args: Args }),
  ...shared
})

const LocalFile = Schema.Union([DockerFile, FolderFile])

/** `COMFY_LOCAL` names a file that cannot be used. */
export class InvalidLocalFile extends Schema.TaggedError<InvalidLocalFile, { readonly brand: unique symbol }>()(
  "InvalidLocalFile",
  { file: Schema.String, why: Schema.String }
) {
  override get message(): string {
    return `COMFY_LOCAL names ${this.file}, which cannot be used: ${this.why}`
  }
  override get [CliError.userMessage](): string {
    return this.message
  }
}

/** The ComfyUI that `COMFY_LOCAL` tells of, or `None` when it is unset. Paths in the file are relative to its folder. */
export const localComfy: Effect.Effect<
  Option.Option<LocalComfy.LocalComfy>,
  Config.ConfigError | InvalidLocalFile,
  Command.Environment
> = Effect.gen(function* () {
  const named = yield* comfyLocal
  if (Option.isNone(named)) {
    return Option.none()
  }
  const path = yield* Path.Path
  const file = path.resolve(named.value)
  const read = yield* Effect.mapError(
    Primitive.FileSchema(LocalFile).parse(file),
    (why) => new InvalidLocalFile({ file, why })
  )
  if (Predicate.hasProperty(read, "docker")) {
    const { docker, ...rest } = read
    return Option.some(LocalComfy.docker({ ...docker, ...rest }))
  }
  const { folder, ...rest } = read
  const from = (each: string) => path.resolve(path.dirname(file), each)
  // A name without a folder is one to find in PATH.
  const python =
    folder.python !== undefined && String.includes(folder.python, "/") ? from(folder.python) : folder.python
  return Option.some(LocalComfy.folder({ ...folder, path: from(folder.path), python, ...rest }))
})

/**
 * Where ComfyUI is, and which one to start there: `COMFYUI_URL` first, then
 * `COMFY_LOCAL`, and otherwise ComfyUI's own default address.
 */
export const comfyTarget = Effect.gen(function* () {
  const url = yield* comfyUrl
  const local = Option.isSome(url) ? Option.none() : yield* localComfy
  const baseUrl = Option.orElse(url, () => Option.map(local, (comfy) => comfy.baseUrl))
  return { local, baseUrl: Option.getOrElse(baseUrl, () => new URL("http://127.0.0.1:8188")) }
})
