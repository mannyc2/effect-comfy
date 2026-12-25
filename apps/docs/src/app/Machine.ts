/** What runs are reckoned for, and where they go: a graphics card, or a ComfyUI of your own. */
import { Effect, Layer, Schema } from "effect"
import { KeyValueStore } from "effect/persistence"
import { Atom, AtomRegistry } from "effect/reactivity"
import { Command, UiAtom } from "effect/ui"
import { nextDoor } from "../comfy/address.ts"
import { CannotReach, Reach } from "../comfy/Reach.ts"
import { gpuIn, Server } from "../comfy/Server.ts"
import { type Gpu, GpuId, gpuOf, usual } from "../data/Gpus.ts"

export const Chosen = Schema.Struct({
  gpu: GpuId,
  /** Your own ComfyUI, while the site is connected to it. */
  server: Schema.NullOr(Server),
  /** It is what someone chose last, and not a card. */
  isYours: Schema.Boolean,
  /** The last address that a ComfyUI was at. */
  address: Schema.String
})
export type Chosen = typeof Chosen.Type

const machineAtom = Atom.make<Chosen>({ gpu: usual, server: null, isYours: false, address: nextDoor }).pipe(
  Atom.keepAlive
)
export const Machine = UiAtom.share(machineAtom, { name: "Machine", schema: Chosen })

/** The sheet that asks for the address of yours is open. */
const askingAtom = Atom.make(false).pipe(Atom.keepAlive)
export const Asking = UiAtom.share(askingAtom, { name: "Asking", schema: Schema.Boolean })

/** Yours, if that is where runs go. Otherwise a page plays them itself. */
export const yoursIn = ({ isYours, server }: Chosen): Server | undefined =>
  isYours && server !== null ? server : undefined

/** What pages reckon with. */
export const gpuFor = (chosen: Chosen): Gpu => {
  const server = yoursIn(chosen)
  return server === undefined ? gpuOf(chosen.gpu) : gpuIn(server)
}

/** Tells it from any other. */
export const keyOf = (chosen: Chosen): string => yoursIn(chosen)?.address ?? chosen.gpu

/** What a browser keeps for the next visit. */
const Kept = Schema.Struct({ gpu: GpuId, isYours: Schema.Boolean, address: Schema.String })
const key = "docs/machine"

/** Changes it, and keeps it for the next visit. */
const changing = Effect.gen(function* () {
  const registry = yield* AtomRegistry.AtomRegistry
  const store = KeyValueStore.toSchemaStore(yield* KeyValueStore.KeyValueStore, Kept)
  return (change: Partial<Chosen>) =>
    Effect.suspend(() => {
      const { server: _, ...kept } = Object.assign({}, registry.get(machineAtom), change)
      registry.set(machineAtom, { ...registry.get(machineAtom), ...change })
      // A browser can refuse to keep anything. The choice still holds for this visit.
      return Effect.ignore(store.set(key, kept))
    })
})

/** Takes a card, also for runs: a page plays them as if it had one. */
export class ChooseGpu extends Command.Service<ChooseGpu>()("docs/ChooseGpu", { args: { gpu: GpuId } }) {
  static readonly layer = this.toLayer(
    Effect.map(
      changing,
      (change) =>
        ({ gpu }) =>
          change({ gpu, isYours: false })
    )
  )
}

/** Goes back to your own ComfyUI, which is still connected. */
export class ChooseYours extends Command.Service<ChooseYours>()("docs/ChooseYours") {
  static readonly layer = this.toLayer(Effect.map(changing, (change) => () => change({ isYours: true })))
}

/** Calls your own ComfyUI, and takes it if it answers. */
export class Connect extends Command.Service<Connect>()("docs/Connect", {
  args: { address: Schema.String },
  success: Server,
  error: CannotReach,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const change = yield* changing
      const { reach } = yield* Reach
      return ({ address }) => Effect.tap(reach(address), (server) => change({ server, isYours: true, address }))
    })
  )
}

/** Whether the browser is going to ask someone about that call, and holds it until they have answered. */
export class AsksFirst extends Command.Service<AsksFirst>()("docs/AsksFirst", {
  args: { address: Schema.String },
  success: Schema.Boolean,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Reach,
      ({ asksFirst }) =>
        ({ address }) =>
          asksFirst(address)
    )
  )
}

export class Disconnect extends Command.Service<Disconnect>()("docs/Disconnect") {
  static readonly layer = this.toLayer(Effect.map(changing, (change) => () => change({ server: null, isYours: false })))
}

/** Opens the sheet that connects yours, from anywhere, or closes it. */
export class AskForYours extends Command.Service<AskForYours>()("docs/AskForYours", {
  args: { open: Schema.Boolean }
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AtomRegistry.AtomRegistry,
      (registry) =>
        ({ open }) =>
          Effect.sync(() => registry.set(askingAtom, open))
    )
  )
}

/**
 * Takes what was chosen in the last visit. It runs after the page is up, since
 * the page was written before anyone knew who would read it. A ComfyUI that
 * doesn't answer any more is no error then: the card is there until it does.
 */
export class RecallMachine extends Command.Service<RecallMachine>()("docs/RecallMachine") {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const registry = yield* AtomRegistry.AtomRegistry
      const store = KeyValueStore.toSchemaStore(yield* KeyValueStore.KeyValueStore, Kept)
      const { reach } = yield* Reach
      return () =>
        Effect.gen(function* () {
          const kept = Effect.flatMap(store.get(key), (found) => Effect.fromOption(found))
          const { address, gpu, isYours } = yield* kept
          registry.set(machineAtom, { gpu, address, server: null, isYours: false })
          if (isYours) {
            const server = yield* reach(address)
            // Someone may have chosen something else since, also the card that is there already.
            const now = registry.get(machineAtom)
            if (now.server === null && (yield* kept).isYours) {
              registry.set(machineAtom, { ...now, server, isYours })
            }
          }
        }).pipe(
          // Every page starts with this, and none may stop because of it.
          Effect.ignoreCause
        )
    })
  )
}

/** What the commands above need, over a store that a browser keeps or a test looks into. */
export const layer = Layer.mergeAll(
  ChooseGpu.layer,
  ChooseYours.layer,
  Connect.layer,
  AsksFirst.layer,
  Disconnect.layer,
  AskForYours.layer,
  RecallMachine.layer
)
