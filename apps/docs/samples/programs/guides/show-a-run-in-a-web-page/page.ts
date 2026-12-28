// oxlint-disable no-underscore-dangle, effecttsgo/async-function, effecttsgo/global-fetch -- the script of a web page has no Effect
// @page a red sailboat at sunset
// @press Paint
// @beside guides/show-a-run-in-a-web-page/route
import { statesOf } from "./states.ts"

const words = document.createElement("input")
const paint = document.createElement("button")
const bar = document.createElement("progress")
const note = document.createElement("p")
const picture = document.createElement("img")
paint.textContent = "Paint"
bar.value = 0
document.body.append(words, paint, bar, note, picture)

paint.addEventListener("click", async () => {
  bar.value = 0
  note.textContent = "Sent"
  const response = await fetch("/api/picture", {
    method: "POST",
    body: words.value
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
})
