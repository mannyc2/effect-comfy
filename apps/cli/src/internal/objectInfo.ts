/**
 * `--object-info <file>`: node classes from a saved `/object_info` body, for
 * the commands that otherwise ask the server for them.
 */
import { Flag } from "effect/cli"
import { NodeSpec } from "effect-comfy/workflow"

/**
 * The flag, read and checked as the command line is parsed. The file is what
 * `GET /object_info` returns, as `comfy get-object-info` prints it.
 */
export const objectInfoFlag = Flag.FileSchema("object-info", NodeSpec.ObjectInfo, { format: "json" }).pipe(
  Flag.withDescription(
    "Read node classes from this saved /object_info JSON (comfy get-object-info > object_info.json) instead of the server"
  ),
  Flag.optional
)
