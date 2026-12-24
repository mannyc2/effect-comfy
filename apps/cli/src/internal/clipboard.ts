/**
 * Puts a picture on the clipboard, with what the system has for that:
 * `osascript` on a Mac, `wl-copy` or `xclip` on Linux.
 */
import { Array, Effect, FileSystem, Path, Schema, Stream } from "effect"
import { CliError } from "effect/cli"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { about } from "./unusable.ts"

/** None of those programs put it there. */
export class NotCopied extends Schema.TaggedError<NotCopied, { readonly brand: unique symbol }>()("NotCopied", {}) {
  override get [CliError.userMessage](): string {
    return (
      "comfy draw: the image was not copied. That takes a Mac, or wl-copy (Wayland) or xclip (X11) and a desktop " +
      "they can reach. Write it to a file with --out instead."
    )
  }
}

const script = [
  "on run argv",
  "set the clipboard to (read (POSIX file (item 1 of argv)) as \u{ab}class PNGf\u{bb})",
  "end run"
]

// `wl-copy` and `xclip` leave a process behind that hands the picture out for
// as long as it is on the clipboard. That holds on to whatever output it is
// given, and has to outlive this one, so it is no part of a group that ends
// with it.
const options = {
  stdin: "ignore",
  stdout: "ignore",
  stderr: "ignore",
  detached: false,
  forceKillAfter: "1 second"
} as const

// A program that waits for a desktop which does not answer would wait for ever.
const patience = "10 seconds"

/** Copies a PNG, trying each program in turn. */
export const copyPng = Effect.fnUntraced(function* (png: Uint8Array) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const folder = yield* about("a temporary folder")(fs.makeTempDirectoryScoped({ prefix: "comfy-draw-" }))
  const file = path.join(folder, "workflow.png")
  yield* about(file)(fs.writeFile(file, png))
  const programs = [
    ChildProcess.make("osascript", [...Array.flatMap(script, (line) => ["-e", line]), file], options),
    ChildProcess.make("wl-copy", ["--type", "image/png"], { ...options, stdin: Stream.make(png) }),
    ChildProcess.make("xclip", ["-selection", "clipboard", "-t", "image/png", "-i", file], options)
  ]
  yield* Effect.firstSuccessOf(
    Array.map(programs, (program) =>
      Effect.filterOrFail(
        Effect.mapError(Effect.timeout(spawner.exitCode(program), patience), () => new NotCopied()),
        (code) => code === ChildProcessSpawner.ExitCode(0),
        () => new NotCopied()
      )
    )
  )
}, Effect.scoped)
