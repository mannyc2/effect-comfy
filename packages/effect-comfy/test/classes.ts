/**
 * Node classes as `/object_info` declares them, for tests that make up a class
 * or hold a few of ComfyUI's own.
 */
import { Effect, Schema } from "effect"
import { NodeSpec } from "../src/workflow/index.ts"

/** Inputs as `/object_info` declares them. */
export type Inputs = Readonly<Record<string, unknown>>

/** What else a class can declare. */
export interface Declared {
  readonly optional?: Inputs
  readonly output?: ReadonlyArray<string>
  /** The outputs' names, where they are not their types. */
  readonly output_name?: ReadonlyArray<string>
  /** Whether it saves or shows a result, which a template needs. */
  readonly output_node?: true
  /** Its title, where that is not its name. */
  readonly display_name?: string
  readonly description?: string
  /** `custom_nodes.*` for a node pack's: ComfyUI's own classes have their widgets from the editor alone. */
  readonly python_module?: string
}

/** The class of a node pack. */
export const pack: Declared = { python_module: "custom_nodes.example" }

/** A class with these required inputs. */
export const classOf = (classType: string, required: Inputs, { optional = {}, output = [], ...rest }: Declared = {}) =>
  Schema.decodeEffect(NodeSpec.NodeDefinition)({
    ...rest,
    name: classType,
    output,
    input: { required, optional }
  }).pipe(
    Effect.map((definition) => NodeSpec.fromDefinition(classType, definition)),
    Effect.orDie
  )

/** Classes as `/object_info` lists them. */
export const classesOf = (objectInfo: unknown) =>
  Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(objectInfo).pipe(
    Effect.map((definitions) => NodeSpec.fromObjectInfo(definitions)),
    Effect.orDie
  )
