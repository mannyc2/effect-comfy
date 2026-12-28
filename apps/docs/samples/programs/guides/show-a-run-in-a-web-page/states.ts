// oxlint-disable no-await-in-loop, effect/noThrowStatement, effect/noNewError, effecttsgo/async-function, effecttsgo/global-json, effecttsgo/prefer-effect-string -- the script of a web page has no Effect
import type { PromptState } from "effect-comfy"

type States = AsyncGenerator<PromptState.PromptState>

/** How a run goes, from the response that tells it. */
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
      return
    }
    // An empty line comes after each event.
    const events = `${text}${value}`.split("\n\n")
    text = events.pop() ?? ""
    for (const event of events) {
      const [, name, data = ""] =
        /^event: (.*)\ndata: (.*)$/.exec(event) ?? []
      if (name === "state") {
        yield JSON.parse(data)
      }
      if (name === "error") {
        throw new Error("The picture could not be made")
      }
    }
  }
}
