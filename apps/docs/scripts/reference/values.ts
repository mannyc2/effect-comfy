/** The library as it runs, for what its types don't say: what a field is described as, and what a value has to be. */
import { Array, Context, Option, Predicate, Record, Schema, SchemaAST } from "effect"
import { Tool } from "effect/ai"
import { OpenRpc, Rpc, RpcSchema } from "effect/rpc"
import * as Client from "effect-comfy"
import * as Cli from "effect-comfy/cli"
import * as Draw from "effect-comfy/draw"
import * as Graph from "effect-comfy/graph"
import * as Host from "effect-comfy/host"
import * as Local from "effect-comfy/local"
import * as Mcp from "effect-comfy/mcp"
import * as Pool from "effect-comfy/pool"
import * as Records from "effect-comfy/records"
import * as Session from "effect-comfy/session"
import * as Skills from "effect-comfy/skills"
import * as Testing from "effect-comfy/testing"
import * as Workflow from "effect-comfy/workflow"
import type { Entry } from "./library.ts"
import { placeOf } from "./names.ts"

/** The modules of each entry point, by its place in the addresses. */
export const entryPoints: Readonly<Record<string, object>> = {
  client: Client,
  cli: Cli,
  draw: Draw,
  graph: Graph,
  host: Host,
  local: Local,
  mcp: Mcp,
  pool: Pool,
  records: Records,
  session: Session,
  skills: Skills,
  testing: Testing,
  workflow: Workflow
}

/** The entry points whose values nobody loads above, by what a program imports them from. */
export const unloaded = (entries: ReadonlyArray<Entry>, loaded = entryPoints): ReadonlyArray<string> =>
  Array.flatMap(entries, ({ from, id }) => (Record.has(loaded, id) ? [] : [from]))

const property = (value: unknown, name: string): unknown =>
  Predicate.hasProperty(value, name) ? value[name] : undefined

const text = (from: unknown, name: string) =>
  Option.liftPredicate(property(from, name), (each) => Predicate.isString(each))

/** What a schema says of a value besides its type. */
export interface Said {
  readonly description: Option.Option<string>
  readonly checks: ReadonlyArray<string>
}

// Every number that comes as JSON is one.
const isPlain = (check: string) => check === "a finite number"

const inOptional = (ast: SchemaAST.AST): SchemaAST.AST =>
  SchemaAST.isUnion(ast) && ast.types.length === 2 && ast.types[1] !== undefined && SchemaAST.isUndefined(ast.types[1])
    ? (ast.types[0] ?? ast)
    : ast

export const saidOf = (schema: Schema.Top): Said => {
  const outer = schema.ast
  const inner = inOptional(outer)
  const checks = [...(outer.checks ?? []), ...(inner === outer ? [] : (inner.checks ?? []))]
  const annotations = [
    outer.annotations,
    inner.annotations,
    // What annotates a schema with checks annotates the last of them.
    ...Array.map(Array.reverse(checks), (check) => check.annotations)
  ]
  return {
    description: Option.firstSomeOf(Array.map(annotations, (each) => text(each, "description"))),
    checks: Array.filter(
      Array.getSomes(Array.map(checks, (check) => text(check.annotations, "expected"))),
      (each) => !isPlain(each)
    )
  }
}

/** The schemas of a struct's or a class's fields, or of the cases of a union, by name. */
const fieldsIn = (value: unknown, name: "fields" | "cases"): Record.ReadonlyRecord<string, Schema.Top> => {
  const fields = property(value, name)
  return Predicate.isObject(fields)
    ? Record.filter(Record.fromEntries(Record.toEntries(fields)), (each) => Schema.isSchema(each))
    : {}
}

export const fieldsOf = (value: unknown): Record.ReadonlyRecord<string, Schema.Top> => {
  const members = property(value, "members")
  return Array.isArray(members)
    ? Array.reduce(members, Record.empty<string, Schema.Top>(), (all, member) =>
        // Of two with one name, the one that says something: another is there to refuse the field.
        Record.union(all, fieldsIn(member, "fields"), (one, other) =>
          Option.isNone(saidOf(one).description) && Option.isSome(saidOf(other).description) ? other : one
        )
      )
    : fieldsIn(value, "fields")
}

export const casesOf = (value: unknown) => fieldsIn(value, "cases")

/** A procedure as it runs. */
export interface Procedure {
  readonly name: string
  readonly payload: Schema.Top
  readonly isStream: boolean
  readonly errors: ReadonlyArray<string>
  readonly description: Option.Option<string>
  readonly reads: boolean
  readonly destroys: boolean
}

export const makeValues = (entries: ReadonlyArray<Entry>, loaded = entryPoints) => {
  /** An export's value. A module whose names are the entry point's own has no name here. */
  const valueOf = (entry: string, module: string | undefined, name: string): unknown => {
    const names = Option.getOrUndefined(Record.get(loaded, entry))
    return property(module === undefined ? names : property(names, module), name)
  }

  // An error of a procedure is the class that a module exports.
  const places = new Map<unknown, string>(
    Array.flatMap(Array.reverse(entries), ({ id, modules }) =>
      Array.flatMap(Array.reverse(modules), (module) =>
        Array.flatMap(module.exports, ({ name }) => {
          const value = valueOf(id, module.name, name)
          return Predicate.isFunction(value) ? [[value, placeOf(module, name)] as const] : []
        })
      )
    )
  )

  const errorsOf = (schema: unknown): ReadonlyArray<string> => {
    const members = property(schema, "members")
    return Array.isArray(members)
      ? Array.dedupe(Array.flatMap(members, (member) => errorsOf(member)))
      : Option.toArray(Option.fromNullishOr(places.get(schema)))
  }

  const procedureOf = (value: unknown): Option.Option<Procedure> => {
    if (!Rpc.isRpc(value)) {
      return Option.none()
    }
    const { _tag: name, annotations, errorSchema, payloadSchema, successSchema }: Rpc.AnyWithProps = value
    const isStream = RpcSchema.isStreamSchema(successSchema)
    return Option.some({
      name,
      payload: payloadSchema,
      isStream,
      errors: errorsOf(isStream ? successSchema.error : errorSchema),
      description: Context.getOption(annotations, OpenRpc.Description),
      reads: Context.get(annotations, Tool.Readonly),
      destroys: Context.get(annotations, Tool.Destructive)
    })
  }

  // A group can hold a procedure with more annotations than the one exported, so they go by their names.
  const procedures = new Map(
    Array.flatMap(entries, ({ id, modules }) =>
      Array.flatMap(modules, (module) =>
        Array.flatMap(module.exports, ({ name }) =>
          Rpc.isRpc(valueOf(id, module.name, name)) ? [[name, placeOf(module, name)] as const] : []
        )
      )
    )
  )

  /** Where the procedures of a group lead, by name, when the value is one. */
  const proceduresOf = (value: unknown): Option.Option<Record.ReadonlyRecord<string, string>> => {
    const requests = property(value, "requests")
    return requests instanceof Map
      ? Option.some(
          Record.fromEntries(
            Array.flatMap(Array.fromIterable(requests.keys()), (key) => {
              const name = globalThis.String(key)
              return Option.toArray(Option.map(Option.fromNullishOr(procedures.get(name)), (to) => [name, to] as const))
            })
          )
        )
      : Option.none()
  }

  return { valueOf, procedureOf, proceduresOf }
}
export type Values = ReturnType<typeof makeValues>
