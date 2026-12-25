/**
 * What starting or stopping a ComfyUI on demand fails with.
 *
 * @since 0.0.10
 */
import { Match, Schema, String } from "effect"

const andLog = (text: string, log: string): string => (String.isEmpty(log) ? text : `${text}:\n${log}`)

/**
 * `docker`, or ComfyUI's Python, could not be run, or refused. `command` is what
 * was run, without its arguments, and `log` what it said.
 *
 * @since 0.0.10
 * @category errors
 */
export class LauncherFailed extends Schema.TaggedError<LauncherFailed, { readonly brand: unique symbol }>()(
  "LauncherFailed",
  { command: Schema.String, log: Schema.String }
) {
  /**
   * @since 0.0.10
   */
  override get message(): string {
    return andLog(`${this.command} failed`, this.log)
  }
}

/**
 * ComfyUI was not there to use. `log` has the end of ComfyUI's own log when it
 * was started.
 *
 * - `Ended`: it was started and ended before it answered. The log says why.
 * - `TimedOut`: it did not answer within `startTimeout`. It is left as it is,
 *   since it may only need longer, and `log` says where its log is.
 * - `WithoutAddOn`: it answered without the add-on that has it stop when idle,
 *   so it was stopped again. Its arguments did not reach ComfyUI, as with an
 *   image whose start script ignores them, or an older copy of
 *   `effect-comfy-bridge` in its `custom_nodes` folder came first.
 * - `OtherServer`: something that is not ComfyUI answers at the port.
 *
 * @since 0.0.10
 * @category errors
 */
export class ComfyNotStarted extends Schema.TaggedError<ComfyNotStarted, { readonly brand: unique symbol }>()(
  "ComfyNotStarted",
  {
    reason: Schema.Literals(["Ended", "TimedOut", "WithoutAddOn", "OtherServer"]),
    port: Schema.Finite,
    log: Schema.String
  }
) {
  /**
   * @since 0.0.10
   */
  override get message(): string {
    return andLog(
      Match.value(this.reason).pipe(
        Match.when("Ended", () => "ComfyUI was started, and ended before it was ready"),
        Match.when("TimedOut", () => "ComfyUI did not answer in time"),
        Match.when(
          "WithoutAddOn",
          () =>
            "ComfyUI started without the add-on that stops it when it is idle, so it was stopped again. Its start script may not pass arguments on to main.py, or its custom_nodes folder has an older effect-comfy-bridge"
        ),
        Match.when("OtherServer", () => `Something that is not ComfyUI answers at port ${this.port}`),
        Match.exhaustive
      ),
      this.log
    )
  }
}
