/** The fake ComfyUI, without a way to reach it. */
import { Array, Context, Effect, Layer, Option, Record, Ref, Result, Stream, SubscriptionRef } from "effect"
import { Socket } from "effect/socket"
import * as AssetRoutes from "./assetRoutes.ts"
import * as AssetStore from "./assetStore.ts"
import { Fake, type FakeOptions } from "./fake.ts"
import { refOf } from "./folders.ts"
import { frame, progressTextFrame } from "./frames.ts"
import { writeLog } from "./log.ts"
import { sendTo } from "./sockets.ts"
import { FakeState, type State, makeState } from "./state.ts"
import { startWorker } from "./worker.ts"

/** What a test sees of `state`, and what it can do to it. */
const fakeOf = (state: State) =>
  Fake.of({
    posts: Ref.get(state.posts),
    posted: (path) =>
      Effect.map(Ref.get(state.posts), (all) =>
        Array.filterMap(all, (post) => (post.path === path ? Result.succeed(post.body) : Result.failVoid))
      ),
    hellos: SubscriptionRef.changes(state.hellos),
    classRequests: Ref.get(state.classRequests),
    files: Ref.get(state.files),
    users: Ref.get(state.users),
    uploadBodies: Ref.get(state.uploadBodies),
    release: SubscriptionRef.update(state.prompts, (prompts) => ({ ...prompts, released: true })),
    dropSockets: Effect.gen(function* () {
      const sockets = yield* SubscriptionRef.getAndSet(state.sockets, [])
      yield* Effect.forEach(sockets, (socket) => Effect.ignore(socket.writer.write(new Socket.CloseEvent(1001))), {
        discard: true
      })
    }),
    clients: Stream.map(SubscriptionRef.changes(state.sockets), (sockets) =>
      Array.map(sockets, (socket) => socket.clientId)
    ),
    submittedWorkflows: Ref.get(state.queued),
    uploads: Effect.gen(function* () {
      const files = yield* Ref.get(state.images)
      const paths = yield* Ref.get(state.uploaded)
      return Array.getSomes(
        Array.map(paths, (path) =>
          Option.flatMap(Record.get(files, path), (bytes) => Option.map(refOf(path), (file) => ({ file, bytes })))
        )
      )
    }),
    clearUploads: Effect.gen(function* () {
      const paths = yield* Ref.getAndSet(state.uploaded, [])
      yield* Ref.update(state.images, (files) => Record.filter(files, (_, path) => !Array.contains(paths, path)))
      yield* Ref.update(state.assets.store, (store) => AssetStore.retire(store, paths))
    }),
    log: (text) => writeLog(state, text),
    send: (type, data) => sendTo(state, undefined, frame(type, data)),
    sendProgressText: (node, text, promptId) => sendTo(state, undefined, progressTextFrame(node, text, promptId)),
    logSubscribers: SubscriptionRef.changes(state.logSubscribers)
  })

/** The fake's state, its worker, and what a test sees of them. */
export const fakeLayer = (options: FakeOptions) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const state = yield* makeState(options)
      yield* startWorker(state)
      return Context.make(Fake, fakeOf(state)).pipe(
        Context.add(FakeState, state),
        Context.add(AssetRoutes.FakeAssets, state.assets)
      )
    })
  )
