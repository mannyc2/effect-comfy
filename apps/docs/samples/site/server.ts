// oxlint-disable-next-line effecttsgo/node-builtin-import -- NodeHttpServer.layer takes Node's createServer
import { createServer } from "node:http"
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node"
import { Array, Layer, Record } from "effect"
import { HttpEffect, HttpRouter, HttpServerResponse } from "effect/http"
import * as Route from "./route.ts"

const Site = HttpRouter.addAll([
  HttpRouter.route("GET", "/", HttpServerResponse.file("index.html")),
  HttpRouter.route("GET", "/page.js", HttpServerResponse.file("page.js")),
  // Each function in route.ts has the name of its method
  ...Array.map(Record.toEntries(Route), ([method, answer]) =>
    HttpRouter.route(method, "/api/picture", HttpEffect.fromWebHandler(answer))
  )
])

const Server = NodeHttpServer.layer(createServer, {
  port: 3000,
  host: "127.0.0.1"
})

HttpRouter.serve(Site).pipe(Layer.provide(Server), Layer.launch, NodeRuntime.runMain)
