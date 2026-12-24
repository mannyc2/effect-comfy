/** The files the rules read to learn what an import names: effect's `.d.ts` files and this repo's sources. */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- oxlint runs a rule synchronously, and Effect's FileSystem is asynchronous
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { NodePath } from "@effect/platform-node"
import { Effect, Option, Path } from "effect"

export const { dirname, join, resolve } = Effect.runSync(Effect.provide(Path.Path, NodePath.layer))

export const repoRoot = resolve(import.meta.dirname, "../..")

export const fileExists = (file: string): boolean => existsSync(file)

export const entriesIn = (folder: string): ReadonlyArray<string> => readdirSync(folder)

/** The text of `file`, or none when it is not there. */
export const textOf = (file: string): Option.Option<string> =>
  existsSync(file) ? Option.some(readFileSync(file, "utf8")) : Option.none()
