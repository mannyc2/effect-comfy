/** Finds the pictures in a value of any shape. */
import { Array, Predicate, Record, Schema } from "effect"
import { Artifact } from "../Artifact.ts"

const isArtifact = Schema.is(Artifact)

// Deep enough for any output, and an end for one that holds itself.
const DEEPEST = 8

/** Every `Artifact` in `value`, looking through arrays and objects, and not through the bytes of a file. */
export const artifactsIn = (value: unknown, depth = 0): ReadonlyArray<Artifact> =>
  isArtifact(value)
    ? [value]
    : depth === DEEPEST || !Predicate.isObjectOrArray(value) || ArrayBuffer.isView(value)
      ? []
      : Array.flatMap(Array.isArray(value) ? value : Record.values({ ...value }), (item) =>
          artifactsIn(item, depth + 1)
        )
