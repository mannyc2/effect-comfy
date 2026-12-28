/**
 * Who may make a call, as the call itself says. Its own module, since `ComfyRpcs`
 * says it of each call and `RpcGuards`, which acts on it, imports from there.
 */
import { Context } from "effect"

/**
 * Who may make a call of a host that has an admin token.
 *
 * @since 0.0.13
 * @category models
 */
export type AccessLevel = "user" | "admin"

/**
 * Annotates a procedure with who may call it on a host that has an admin
 * token. One that says nothing is the admin's, so a procedure somebody forgets
 * to annotate is refused to users rather than open to them. A host with one
 * token lets that token make every call.
 *
 * Annotate each procedure: an annotation of its group is not read, and
 * `annotateRpcs` leaves out the procedures added after it.
 *
 * ```ts
 * const Greet = Rpc.make("Greet", { success: Schema.String }).annotate(RpcGuards.Access, "user")
 * ```
 *
 * @since 0.0.13
 * @category annotations
 */
export const Access = Context.Reference<AccessLevel>("effect-comfy/RpcGuards/Access", { defaultValue: () => "admin" })

/** Annotations that say who may make a call, and what it does (`Tool.Readonly`, `Tool.Destructive`). */
export const access = <I>(level: AccessLevel, hint: Context.Key<I, boolean>, value: boolean) =>
  Context.make(Access, level).pipe(Context.add(hint, value))
