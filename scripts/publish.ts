/**
 * How `alchemy.run.ts` publishes the workspace packages to npm, apart from
 * the stack so `publish.test.ts` can run it.
 */
import { Array, Option, Record, Result } from "effect"

/**
 * Publishes the package in the working directory as `$PACKAGE` at
 * `$VERSION`, unless npm already has that version: `bun pm pack` packs it
 * into `$TARBALLS` and prints the tarball's path, and `npm publish` sends
 * that tarball. When the pack fails, or prints anything but a file, the
 * script fails before `npm publish`, which would otherwise be handed
 * whatever the pack printed, or an empty argument.
 */
export const publishScript = Array.join(
  [
    "set -eu",
    'if [ "$(npm view "$PACKAGE@$VERSION" version 2>/dev/null)" = "$VERSION" ]; then',
    '  echo "$PACKAGE@$VERSION is already on npm, skipped"',
    "else",
    '  tarball="$(bun pm pack --quiet --destination "$TARBALLS")"',
    '  if [ ! -f "$tarball" ]; then',
    '    echo "bun pm pack printed no tarball: $tarball" >&2',
    "    exit 1",
    "  fi",
    '  npm publish "$tarball"',
    "fi"
  ],
  "\n"
)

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
