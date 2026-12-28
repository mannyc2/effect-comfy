/**
 * Builds the page's script when the app starts, so that there is no build to run
 * first and none to forget.
 *
 * @since 0.0.0
 */
import { Array, Effect, Schema } from "effect"

/**
 * The page's code does not build.
 *
 * @since 0.0.0
 * @category errors
 */
export class PageBroken extends Schema.TaggedError<PageBroken, { readonly brand: unique symbol }>()("PageBroken", {
  problems: Schema.Array(Schema.String)
}) {
  /**
   * @since 0.0.0
   */
  override get message() {
    return `The page does not build:\n${Array.join(this.problems, "\n")}`
  }
}

// What the app uses of Bun's bundler. Bun is what runs the app, and its types would replace Node's here.
interface Bundler {
  readonly build: (options: {
    readonly entrypoints: ReadonlyArray<string>
    readonly target: "browser"
    readonly format: "esm"
    readonly minify: boolean
    readonly conditions: ReadonlyArray<string>
    readonly throw: false
  }) => Promise<{
    readonly success: boolean
    readonly outputs: ReadonlyArray<{ readonly text: () => Promise<string> }>
    readonly logs: ReadonlyArray<{ readonly message: string }>
  }>
}
declare const Bun: Bundler

/**
 * The script of the page whose code starts in the file `entry`.
 *
 * @since 0.0.0
 * @category building
 */
export const bundle = Effect.fnUntraced(function* (entry: string) {
  const built = yield* Effect.promise(() =>
    Bun.build({
      entrypoints: [entry],
      target: "browser",
      format: "esm",
      minify: true,
      conditions: ["@effect-comfy/source"],
      throw: false
    })
  )
  const [script] = built.outputs
  if (!built.success || script === undefined) {
    return yield* new PageBroken({ problems: Array.map(built.logs, ({ message }) => message) })
  }
  return yield* Effect.promise(() => script.text())
})
