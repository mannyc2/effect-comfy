import { Layer, Schedule } from "effect"
import { ComfyBackends, ComfyPool, ComfyRouter } from "effect-comfy/pool"

// ---cut---
const server = (name: string) => ({
  connection: {
    baseUrl: new URL(`http://${name}:8188`),
    reconnect: Schedule.spaced("1 second")
  }
})

const Comfy = ComfyPool.layerComfyClient({
  router: ComfyRouter.consistentHash()
}).pipe(
  Layer.provide(
    ComfyBackends.layer({
      "gpu-0": server("gpu-0"),
      "gpu-1": server("gpu-1"),
      "gpu-2": server("gpu-2")
    })
  )
)
// ---cut-after---

export { Comfy }
