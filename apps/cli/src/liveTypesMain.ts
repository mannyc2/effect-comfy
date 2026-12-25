/**
 * The program TypeScript runs for a project whose `tsconfig.json` names this
 * package under `contentMappers`, as `typescript.contentMapper` in our
 * `package.json` tells it: `LiveTypes` on Node's platform services.
 *
 * @since 0.0.8
 */
import { answerInitialize } from "./internal/contentMapperStart.ts"

await answerInitialize(process, "comfy")

// Loaded only now, because an `import` declaration would load it all before that answer.
const { Layer } = await import("effect")
const NodeRuntime = await import("@effect/platform-node/NodeRuntime")
const LiveTypes = await import("./internal/liveTypes.ts")
const Platform = await import("./internal/platform.ts")

LiveTypes.layer.pipe(Layer.provide(Platform.layer), Layer.launch, NodeRuntime.runMain)
