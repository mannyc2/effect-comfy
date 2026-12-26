/** A client of a fake ComfyUI in memory, which nothing else in the program shares. */
import { Layer } from "effect"
import { Reactivity } from "effect/reactivity"
import * as ComfyClient from "../../ComfyClient.ts"
import type * as ComfyConnection from "../../ComfyConnection.ts"
import { MemoryConnection } from "./connection.ts"
import { type Fake, type FakeOptions } from "./fake.ts"
import { fakeLayer } from "./fakeLayer.ts"

/**
 * Effect builds a layer once in a program, however many others it is a part
 * of, so two fakes would share their routes and their connection. Each is
 * built apart from every other, and is one fake wherever it is used. Its
 * connection still refreshes the queries of the program, whose `Reactivity`
 * is Effect's own.
 */
export const apart = <A, E, R>(fake: Layer.Layer<A, E, R>) =>
  Layer.suspend(() => Layer.fresh(fake)).pipe(Layer.provide(Reactivity.layer))

/** `FakeComfy.layerClientWith`, which the dry run asks for more. */
export const memoryClient = (
  options: FakeOptions
): Layer.Layer<Fake | ComfyConnection.ComfyConnection | ComfyClient.ComfyClient> =>
  apart(
    ComfyClient.layerFromConnection.pipe(Layer.provideMerge(MemoryConnection), Layer.provideMerge(fakeLayer(options)))
  )
