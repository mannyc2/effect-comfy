// @name page.ts
// @page a red sailboat at sunset
// @press Paint
// @beside guides/show-a-run-in-a-web-page/answer
const words = document.createElement("input")
const paint = document.createElement("button")
const picture = document.createElement("img")
paint.textContent = "Paint"
document.body.append(words, paint, picture)

paint.addEventListener("click", async () => {
  const response = await fetch("/api/picture", {
    method: "POST",
    body: words.value
  })
  picture.src = URL.createObjectURL(await response.blob())
})
