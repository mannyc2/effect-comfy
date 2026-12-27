/**
 * The calls of a pool as its host serves them, `MultiHost.MultiHostRpcs`: apart
 * from the host, so that a remote `PoolClient` reads them without its code.
 */
import { ComfyRpcs } from "../../ComfyRpcs.ts"
import * as RpcGuards from "../../RpcGuards.ts"
import { Routing } from "../PoolRouting.ts"

/** `ComfyPool.PooledRpcs` behind the guards of a host. */
export class PooledHostRpcs extends ComfyRpcs.middleware(Routing)
  .middleware(RpcGuards.RateLimit)
  .middleware(RpcGuards.BearerToken)
  .middleware(RpcGuards.HideDefects) {}
