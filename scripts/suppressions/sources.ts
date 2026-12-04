/**
 * The files `scripts/suppressions.ts` reads: every `.ts` file under the root
 * but those `.oxlintrc.json`'s `ignorePatterns` leave out, as oxlint does.
 * (oxlint also skips what `.gitignore` names, which holds no source.) Kept
 * apart from that script, which runs on import, so it can be tested.
 */
import { Array, Effect, FileSystem, IgnoreFile, Order, Path, PathFilter, Schema } from "effect"

const OxlintConfig = Schema.fromJsonString(
  Schema.Struct({ ignorePatterns: Schema.optional(Schema.Array(Schema.String)) })
)

/**
 * Relative to `root`, sorted, and `/`-separated on every platform, as the
 * ledger names them. oxlint reads `ignorePatterns` as `.gitignore` lines.
 */
export const sourceFiles = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const config = yield* Schema.decodeEffect(OxlintConfig)(yield* fs.readFileString(path.join(root, ".oxlintrc.json")))
  const ignored = IgnoreFile.gitignore(Array.join(config.ignorePatterns ?? [], "\n"))
  const files = yield* fs.glob(PathFilter.restrict("**/*.ts", ignored), { root })
  return Array.sort(files, Order.String)
})
