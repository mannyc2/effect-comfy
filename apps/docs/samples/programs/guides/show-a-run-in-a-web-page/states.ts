// oxlint-disable no-await-in-loop, no-underscore-dangle, effect/noThrowStatement, effect/noNewError, effecttsgo/async-function, effecttsgo/global-json, effecttsgo/prefer-effect-string -- the script of a web page has no Effect
import type { PromptState } from "effect-comfy"

type States = AsyncGenerator<PromptState.PromptState>

/** How a run goes, up to its end, from the response that tells it. */
export async function* statesOf(response: Response): States {
  if (!response.ok || response.body === null) {
    throw new Error(await response.text())
  }
  const reader = response.body
    .pipeThrough(new TextDecoderStream())
    .getReader()
  let text = ""
  while (true) {
    const { done, value } = await reader.read()
    if (done) {
      throw new Error("The answer ended too soon")
    }
    // An empty line comes after each event.
    const events = `${text}${value}`.split("\n\n")
    text = events.pop() ?? ""
    for (const event of events) {
      const [, name, data = ""] =
        /^event: (.*)\ndata: ([^]*)$/.exec(event) ?? []
      if (name === "state") {
        const state: PromptState.PromptState = JSON.parse(data)
        yield state
        if (state._tag !== "Queued" && state._tag !== "Running") {
          return
        }
      }
      if (name === "error") {
        throw new Error("The picture could not be made")
      }
    }
  }
}
