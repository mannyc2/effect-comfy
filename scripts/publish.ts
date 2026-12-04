/**
 * How `alchemy.run.ts` publishes the workspace packages to npm, apart from
 * the stack so `publish.test.ts` can run it.
 */
import { UserFacingError } from "alchemy/UserFacingError"
import { Array, Console, Data, Effect, FileSystem, Option, Record, Result, Stream, String } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

export class PublishError extends Data.TaggedError("PublishError")<{
  readonly message: string
}> {
  readonly [UserFacingError] = true as const
}

export interface PublishInput {
  readonly name: string
  readonly version: string
  readonly directory: string
  readonly tarballs: string
  readonly env?: Readonly<Record<string, string>> | undefined
}

export interface PublishOutcome {
  readonly name: string
  readonly version: string
  readonly status: "published" | "skipped"
  readonly tarball?: string | undefined
}

const runCapture = Effect.fnUntraced(function* (command: ChildProcess.Command) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(command)
      const [stdout, stderr, code] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(handle.stdout)),
          Stream.mkString(Stream.decodeText(handle.stderr)),
          handle.exitCode
        ],
        { concurrency: 3 }
      )
      return { stdout, stderr, code }
    })
  )
})

const formatFailure = (label: string, code: ChildProcessSpawner.ExitCode, stderr: string, stdout: string): string => {
  const detail = String.trim(stderr) || String.trim(stdout)
  return detail === "" ? `${label} exited with code ${code}` : `${label} exited with code ${code}: ${detail}`
}

/**
 * Publishes the package in `directory` as `name@version`, unless npm already
 * has that version: `bun pm pack` packs it into `tarballs` and prints the
 * tarball's path, and `npm publish` sends that tarball. When the pack fails,
 * or prints anything but an existing file, this fails before `npm publish`.
 */
export const publishPackage = Effect.fn("publishPackage")(function* (input: PublishInput) {
  const fs = yield* FileSystem.FileSystem
  const execOptions = {
    cwd: input.directory,
    extendEnv: true,
    ...(input.env !== undefined ? { env: input.env } : {})
  }

  const viewed = yield* runCapture(
    ChildProcess.make("npm", ["view", `${input.name}@${input.version}`, "version"], execOptions)
  )
  if (viewed.code === ChildProcessSpawner.ExitCode(0) && String.trim(viewed.stdout) === input.version) {
    yield* Console.log(`${input.name}@${input.version} is already on npm, skipped`)
    return {
      name: input.name,
      version: input.version,
      status: "skipped"
    } satisfies PublishOutcome
  }

  const packed = yield* runCapture(
    ChildProcess.make("bun", ["pm", "pack", "--quiet", "--destination", input.tarballs], execOptions)
  )
  if (packed.code !== ChildProcessSpawner.ExitCode(0)) {
    return yield* new PublishError({
      message: formatFailure(`bun pm pack (${input.name})`, packed.code, packed.stderr, packed.stdout)
    })
  }

  const tarball = String.trim(packed.stdout)
  const hasFile = tarball !== "" && (yield* fs.exists(tarball)) && (yield* fs.stat(tarball)).type === "File"
  if (!hasFile) {
    return yield* new PublishError({
      message: `bun pm pack printed no tarball: ${tarball}`
    })
  }

  const published = yield* runCapture(ChildProcess.make("npm", ["publish", tarball], execOptions))
  if (published.code !== ChildProcessSpawner.ExitCode(0)) {
    return yield* new PublishError({
      message: formatFailure(
        `npm publish (${input.name}@${input.version})`,
        published.code,
        published.stderr,
        published.stdout
      )
    })
  }

  return {
    name: input.name,
    version: input.version,
    status: "published",
    tarball
  } satisfies PublishOutcome
})

/** What a package's manifest says about the packages it needs. */
export interface Dependent {
  readonly name: string
  readonly dependencies?: Readonly<Record<string, string>> | undefined
  readonly peerDependencies?: Readonly<Record<string, string>> | undefined
}

/** Which of these names a package depends on, as a dependency or a peer. */
export const dependsOn = (pkg: Dependent, names: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.filter(
    names,
    (name) =>
      name !== pkg.name && (Record.has(pkg.dependencies ?? {}, name) || Record.has(pkg.peerDependencies ?? {}, name))
  )

/**
 * The packages in an order to publish them: each after those of them it
 * depends on. None when some depend on each other in a cycle, which no order
 * publishes.
 */
export const publishOrder = <P extends Dependent>(packages: ReadonlyArray<P>): Option.Option<ReadonlyArray<P>> => {
  const names = Array.map(packages, (pkg) => pkg.name)
  const after = (order: ReadonlyArray<P>, waiting: ReadonlyArray<P>): Option.Option<ReadonlyArray<P>> => {
    const [ready, blocked] = Array.partition(waiting, (pkg) =>
      Array.every(dependsOn(pkg, names), (name) => Array.some(order, (done) => done.name === name))
        ? Result.succeed(pkg)
        : Result.fail(pkg)
    )
    if (Array.isReadonlyArrayEmpty(blocked)) {
      return Option.some([...order, ...ready])
    }
    return Array.isReadonlyArrayEmpty(ready) ? Option.none() : after([...order, ...ready], blocked)
  }
  return after([], packages)
}
