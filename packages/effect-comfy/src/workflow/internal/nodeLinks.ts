/**
 * How many of ComfyUI's templates, and of the packs in
 * `scripts/node-links/packs.json`, link an output of one node class to an
 * input of another. `bun run node-links:update` writes the JSON file.
 *
 * Import it with `import()`, so that only who asks loads the file. A module
 * around the file, since Metro, React Native's bundler, takes no options in
 * `import()`, and Node wants them for JSON.
 */
import links from "./nodeLinks.json" with { type: "json" }
import type { NodeLinks } from "./nodeRanking.ts"

export const nodeLinks: NodeLinks = links
