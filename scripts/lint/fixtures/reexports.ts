/**
 * Names passed on by `export { … }` lists, with and without `from`, as
 * `RpcMcp` passes on `toolName`, for `no-point-free` in `../plugin.test.ts` to
 * read.
 */
import { decode } from "./functions.ts"

const helper = (text: string): string => text

export { helper, helper as renamed, decode as parse }

export {
  /**
   * Documented inside the list, as `RpcMcp` documents `toolName`.
   */
  twice
} from "./functions.ts"

export * from "./tagged.ts"
