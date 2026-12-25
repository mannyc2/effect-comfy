/**
 * What `@effect/platform-node` and `node:http` are for a program that runs in
 * the page: its network is the page's own, its files are kept in memory, and
 * `runMain` leaves the program to whoever runs it. Only code from
 * `samples/programs` gets this in place of the real ones, once the compiler has
 * checked it against those. What a terminal gives a program, `play` provides.
 */
import type { Effect } from "effect"
import * as Net from "../lab/Network.ts"
import { layerFiles } from "./files.ts"

/** What others call the machine that a program runs on. */
const machine = "studio"

export const NodeRuntime = { runMain: <A, E, R>(program: Effect.Effect<A, E, R>) => program }
export const NodeServices = { layer: layerFiles }
export const NodeFileSystem = { layer: layerFiles }
export const NodeSocket = { layerWebSocketConstructor: Net.layerSockets }
export const NodeHttpServer = {
  layer: (_: unknown, { host, port }: { readonly port: number; readonly host?: string }) =>
    Net.layerServer(port, host === "0.0.0.0" ? machine : undefined)
}
/** The page's network has its own way to listen. */
export const createServer = (): undefined => undefined
