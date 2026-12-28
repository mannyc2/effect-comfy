// @name page.ts
// oxlint-disable no-underscore-dangle, effect/noModuleLevelMutableState, effect/noTryCatch, effecttsgo/async-function, effecttsgo/global-fetch -- the script of a web page has no Effect
// @page a red sailboat at sunset
// @press Paint
// @press 2000 Stop
// @press 900 Paint
// @beside guides/show-a-run-in-a-web-page/route
import { statesOf } from "./states.ts"

const words = document.createElement("input")
const paint = document.createElement("button")
const stop = document.createElement("button")
const bar = document.createElement("progress")
const note = document.createElement("p")
const picture = document.createElement("img")
paint.textContent = "Paint"
stop.textContent = "Stop"
stop.disabled = true
bar.value = 0
document.body.append(words, paint, stop, bar, note, picture)

let run = new AbortController()
stop.addEventListener("click", () => run.abort())

paint.addEventListener("click", async () => {
  run = new AbortController()
  paint.disabled = true
  stop.disabled = false
  bar.value = 0
  note.textContent = "Sent"
  try {
    const response = await fetch("/api/picture", {
      method: "POST",
      body: words.value,
      signal: run.signal
    })
    for await (const state of statesOf(response)) {
      note.textContent = state._tag
      if (state._tag === "Running") {
        bar.value = state.overallProgress ?? 0
        note.textContent = state.activeNode?.title ?? "Running"
      }
      if (state._tag === "Succeeded") {
        bar.value = 1
        picture.src = `/api/picture?id=${state.promptId}`
      }
      if (state._tag === "Failed") {
        note.textContent = state.failure.message
      }
    }
  } catch (error) {
    note.textContent = run.signal.aborted ? "Stopped" : String(error)
  }
  paint.disabled = false
  stop.disabled = true
})
