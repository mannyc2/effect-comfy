/**
 * The program TypeScript runs for a project whose `tsconfig.json` names this
 * package under `contentMappers`, as `typescript.contentMapper` in our
 * `package.json` tells it: `LiveTypes` on Node's platform services.
 *
 * It has to start fast. TypeScript 7.1 gives it five seconds to load and answer, or
 * reports an error, and that has to be enough on a busy computer too.
 *
 * @since 0.0.8
 */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import { Layer } from "effect"
import * as LiveTypes from "./internal/liveTypes.ts"
import * as Platform from "./internal/platform.ts"

LiveTypes.layer.pipe(Layer.provide(Platform.layer), Layer.launch, NodeRuntime.runMain)
