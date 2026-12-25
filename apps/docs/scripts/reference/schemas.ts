/** The type that a schema is of, read from how the source writes the schema, which keeps the names that a type loses. */
import { Array, Data, Effect, Option, Predicate, Record, String } from "effect"
import type { Expression, Node, ObjectLiteralExpression } from "typescript/unstable/ast"
import {
  isArrayLiteralExpression,
  isArrowFunction,
  isAsExpression,
  isBlock,
  isCallExpression,
  isClassDeclaration,
  isComputedPropertyName,
  isIdentifier,
  isObjectLiteralExpression,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isSatisfiesExpression,
  isShorthandPropertyAssignment,
  isSpreadAssignment,
  isSpreadElement,
  isStringLiteral,
  isVariableDeclaration
} from "typescript/unstable/ast/is"
import { type Comment, readComment } from "./comments.ts"
import { Compiler, type CompilerError } from "./compiler.ts"
import { Names } from "./names.ts"
import type { Part } from "./written.ts"

export interface Typed {
  readonly parts: ReadonlyArray<Part>
  readonly optional: boolean
}

/** A field of a schema: what it is called, its type, and the comment on it. */
export interface SchemaField extends Typed {
  readonly name: string
  readonly comment: Option.Option<Comment>
}

/** One of the values that a union of them can be. */
interface SchemaCase {
  readonly name: string
  readonly comment: Option.Option<Comment>
  readonly fields: ReadonlyArray<SchemaField>
}

/** What a schema is made of, for a page to list. */
export type SchemaBody = Data.TaggedEnum<{
  Fields: { readonly fields: ReadonlyArray<SchemaField> }
  Cases: { readonly cases: ReadonlyArray<SchemaCase> }
  Other: { readonly type: Typed }
}>
export const SchemaBody = Data.taggedEnum<SchemaBody>()

const plain: Readonly<Record<string, string>> = {
  String: "string",
  NonEmptyString: "string",
  Trimmed: "string",
  Number: "number",
  Finite: "number",
  Int: "number",
  Uint: "number",
  FiniteFromString: "number",
  Boolean: "boolean",
  BigInt: "bigint",
  Unknown: "unknown",
  Any: "any",
  Void: "void",
  Undefined: "undefined",
  Null: "null",
  Never: "never",
  Uint8Array: "Uint8Array",
  Date: "Date",
  Defect: "unknown"
}

/** Schemas whose type is one of Effect's, or of `Schema` itself. */
const ofEffect: Readonly<Record<string, string>> = {
  DateTimeUtc: "DateTime.Utc",
  Duration: "Duration.Duration",
  Json: "Schema.Json",
  JsonArray: "Schema.JsonArray",
  JsonObject: "Schema.JsonObject"
}

// What a schema can be piped through that leaves its type as it is, but for a brand.
const kept = /^Schema\.(?:brand|annotate|annotateKey|check|withDecodingDefault\w*|withConstructorDefault)\(/
const brand = /^Schema\.brand\("([^"]+)"\)$/

const one = (...parts: ReadonlyArray<Part>): Typed => ({ parts, optional: false })

const between = (parts: ReadonlyArray<Typed>, separator: string): ReadonlyArray<Part> =>
  Array.flatMap(parts, ({ parts: own }, index) => (index === 0 ? own : [separator, ...own]))

const quoted = (node: Node): string => (isStringLiteral(node) ? `"${node.text}"` : node.getText())

/** A field as a type has it: `name?: string`. */
export const memberParts = ({
  name,
  optional,
  parts
}: Pick<SchemaField, "name" | "optional" | "parts">): ReadonlyArray<Part> => [
  /^[\w$]+$/.test(name) ? name : `"${name}"`,
  optional ? "?: " : ": ",
  ...parts
]

/** An object type with these fields, on one line. */
export const objectParts = (fields: ReadonlyArray<SchemaField>, tag?: string): ReadonlyArray<Part> => {
  const members = [
    ...(tag === undefined ? [] : [[`_tag: "${tag}"`]]),
    ...Array.map(fields, (field) => memberParts(field))
  ]
  return Array.isReadonlyArrayEmpty(members)
    ? ["{}"]
    : ["{ ", ...Array.flatMap(members, (member, index) => [index === 0 ? "" : "; ", ...member]), " }"]
}

// The object that a procedure is made with.
const definitionIn = (node: Expression): ObjectLiteralExpression | undefined => {
  if (!isCallExpression(node)) {
    return undefined
  }
  const { arguments: args, expression } = node
  return expression.getText() === "Rpc.make"
    ? Array.findFirst(args, (each) => isObjectLiteralExpression(each)).pipe(Option.getOrUndefined)
    : isPropertyAccessExpression(expression)
      ? definitionIn(expression.expression)
      : undefined
}

const commentOn = (node: Node): Option.Option<Comment> =>
  Option.map(Array.last(node.jsDoc ?? []), (each) => readComment(each.getText()))

export const makeSchemas = Effect.gen(function* () {
  const compiler = yield* Compiler
  const names = yield* Names
  /** What the reader below had no rule for. The compiler gives the type of those, without its names. */
  const unread: Array<string> = []

  const initializerOf = Effect.fnUntraced(function* (node: Node) {
    const [symbol = Option.none()] = yield* compiler.symbols([node])
    const nodes = Option.isSome(symbol) ? yield* compiler.declarations(symbol.value) : []
    return Array.findFirst(nodes, (each) =>
      isVariableDeclaration(each) ? Option.fromNullishOr(each.initializer) : Option.none()
    )
  })

  const ofType = Effect.fnUntraced(function* (expression: Expression) {
    unread.push(String.slice(String.replaceAll(expression.getText(), /\s+/g, " "), 0, 90))
    const type = yield* compiler.ask((checker) => checker.getTypeAtLocation(expression))
    const member =
      type === undefined ? undefined : yield* compiler.ask((checker) => checker.getPropertyOfType(type, "Type"))
    const inner =
      member === undefined
        ? undefined
        : yield* compiler.ask((checker) => checker.getTypeOfSymbolAtLocation(member, expression))
    return one(yield* compiler.textOf(inner))
  })

  const fieldsOf: (object: Expression) => Effect.Effect<ReadonlyArray<SchemaField>, CompilerError> = Effect.fnUntraced(
    function* (object: Expression) {
      if (isIdentifier(object) || isPropertyAccessExpression(object)) {
        return yield* spread(object)
      }
      if (!isObjectLiteralExpression(object)) {
        return []
      }
      return Array.flatten(
        yield* Effect.forEach(
          object.properties,
          Effect.fnUntraced(function* (property) {
            if (isSpreadAssignment(property)) {
              return yield* spread(property.expression)
            }
            if (isPropertyAssignment(property) || isShorthandPropertyAssignment(property)) {
              const value = isPropertyAssignment(property) ? property.initializer : property.name
              const { optional, parts } = isComputedPropertyName(value) ? one("unknown") : yield* typeOf(value)
              const name = isStringLiteral(property.name) ? property.name.text : property.name.getText()
              // A field that must be left out, as the other way to give a payload has it.
              const isRefused = optional && parts.length === 1 && parts[0] === "never"
              return isRefused ? [] : [{ name, parts, optional, comment: commentOn(property) }]
            }
            return []
          })
        )
      )
    }
  )

  // `...ImageRef.fields`, or `...queueing` for an object with some fields.
  const spread = Effect.fnUntraced(function* (node: Expression) {
    const target = isPropertyAccessExpression(node) && node.name.text === "fields" ? node.expression : node
    const initializer = yield* initializerOf(target)
    if (Option.isNone(initializer)) {
      return []
    }
    if (isObjectLiteralExpression(initializer.value)) {
      return yield* fieldsOf(initializer.value)
    }
    const body = yield* bodyOf(initializer.value)
    return Predicate.isTagged(body, "Fields") ? body.fields : []
  })

  // A list as it is written, or the one that a name or a spread stands for.
  const members: (node: Expression | undefined) => Effect.Effect<ReadonlyArray<Expression>, CompilerError> =
    Effect.fnUntraced(function* (node: Expression | undefined) {
      if (node !== undefined && isAsExpression(node)) {
        return yield* members(node.expression)
      }
      if (node !== undefined && isIdentifier(node)) {
        return yield* members(Option.getOrUndefined(yield* initializerOf(node)))
      }
      if (node === undefined || !isArrayLiteralExpression(node)) {
        return []
      }
      return Array.flatten(
        yield* Effect.forEach(
          node.elements,
          Effect.fnUntraced(function* (element) {
            return isSpreadElement(element) ? yield* members(element.expression) : [element]
          })
        )
      )
    })

  const called = Effect.fnUntraced(function* (name: string, args: ReadonlyArray<Expression>, whole: Expression) {
    const [first, second] = args
    const inner = first === undefined ? Effect.succeed(one("unknown")) : typeOf(first)
    switch (name) {
      case "optional":
      case "optionalKey":
        return { ...(yield* inner), optional: true }
      case "Array":
        return one("ReadonlyArray<", ...(yield* inner).parts, ">")
      case "NonEmptyArray":
        return one("readonly [", ...(yield* inner).parts, ", ...Array<", ...(yield* inner).parts, ">]")
      case "NullOr":
        return one(...(yield* inner).parts, " | null")
      case "NullishOr":
        return one(...(yield* inner).parts, " | null | undefined")
      case "UndefinedOr":
        return one(...(yield* inner).parts, " | undefined")
      case "Option":
        return one("Option<", ...(yield* inner).parts, ">")
      case "Redacted":
        return one("Redacted<", ...(yield* inner).parts, ">")
      case "suspend":
        return first !== undefined && isArrowFunction(first) && !isBlock(first.body)
          ? yield* typeOf(first.body)
          : one("unknown")
      case "Record":
        return second === undefined
          ? one("unknown")
          : one("Record<", ...(yield* inner).parts, ", ", ...(yield* typeOf(second)).parts, ">")
      case "Literal":
        return one(first === undefined ? "never" : quoted(first))
      case "Literals":
        return one(
          ...between(
            Array.map(yield* members(first), (each) => one(quoted(each))),
            " | "
          )
        )
      case "Union":
        return one(...between(yield* Effect.forEach(yield* members(first), (each) => typeOf(each)), " | "))
      case "Tuple":
        return one(
          "readonly [",
          ...between(yield* Effect.forEach(yield* members(first), (each) => typeOf(each)), ", "),
          "]"
        )
      case "TupleWithRest": {
        const rest = yield* Effect.forEach(yield* members(second), (each) => typeOf(each))
        const head = first !== undefined && isCallExpression(first) ? yield* members(first.arguments[0]) : []
        return one(
          "readonly [",
          ...between(
            [
              ...(yield* Effect.forEach(head, (each) => typeOf(each))),
              ...Array.map(rest, ({ parts }) => one("...Array<", ...parts, ">"))
            ],
            ", "
          ),
          "]"
        )
      }
      case "Struct":
        return first === undefined ? one("{}") : one(...objectParts(yield* fieldsOf(first)))
      case "StructWithRest":
        return one(
          ...(yield* inner).parts,
          ...Array.flatMap(yield* Effect.forEach(yield* members(second), (each) => typeOf(each)), ({ parts }) => [
            " & ",
            ...parts
          ])
        )
      case "Defect":
        return one("unknown")
      case "fromJsonString":
      case "toType":
      case "toCodecJson":
        return yield* inner
      default:
        return yield* ofType(whole)
    }
  })

  const typeOf: (node: Expression) => Effect.Effect<Typed, CompilerError> = Effect.fnUntraced(function* (
    node: Expression
  ) {
    if (isParenthesizedExpression(node) || isAsExpression(node) || isSatisfiesExpression(node)) {
      return yield* typeOf(node.expression)
    }
    if (isIdentifier(node)) {
      const [place = Option.none()] = yield* names.ofNodes([node])
      const initializer = Option.isSome(place) ? Option.none() : yield* initializerOf(node)
      return Option.isSome(initializer) ? yield* typeOf(initializer.value) : one(node)
    }
    if (isPropertyAccessExpression(node)) {
      const name = node.name.text
      if (node.expression.getText() === "Schema") {
        const known = Option.orElse(Record.get(plain, name), () => Record.get(ofEffect, name))
        if (Option.isNone(known)) {
          return yield* ofType(node)
        }
        const to = Option.isSome(Record.get(ofEffect, name))
          ? yield* Effect.orDie(names.ofEffect(known.value))
          : Option.none()
        return one(
          Option.match(to, {
            onNone: () => known.value,
            onSome: (place) => ({ text: String.replace(known.value, /^(\w+)\.\1$/, "$1"), to: place })
          })
        )
      }
      const [, place = Option.none()] = yield* names.ofNodes([node.expression, node.name])
      return Option.isSome(place) ? one(node) : yield* ofType(node)
    }
    if (isCallExpression(node)) {
      const { arguments: args, expression } = node
      if (isPropertyAccessExpression(expression)) {
        if (expression.expression.getText() === "Schema") {
          return yield* called(expression.name.text, args, node)
        }
        if (Array.contains(["annotate", "annotateKey", "check"], expression.name.text)) {
          return yield* typeOf(expression.expression)
        }
        if (expression.name.text === "pipe" && Array.every(args, (each) => kept.test(each.getText()))) {
          const inner = yield* typeOf(expression.expression)
          const brands = Array.flatMap(args, (each) =>
            Option.toArray(Option.flatMapNullishOr(String.match(each.getText(), brand), ([, name]) => name))
          )
          const to = yield* Effect.orDie(names.ofEffect("Brand.Brand"))
          return {
            ...inner,
            parts: [
              ...inner.parts,
              ...Array.flatMap(brands, (name) => [
                " & ",
                Option.match(to, { onNone: () => "Brand", onSome: (place) => ({ text: "Brand", to: place }) }),
                `<"${name}">`
              ])
            ]
          }
        }
      }
      if (isIdentifier(expression)) {
        const made = yield* initializerOf(expression)
        if (Option.isSome(made) && isArrowFunction(made.value) && !isBlock(made.value.body)) {
          return yield* typeOf(made.value.body)
        }
      }
    }
    return yield* ofType(node)
  })

  // The cases as they are written, or those that a name or a spread stands for.
  const casesOf: (cases: Expression) => Effect.Effect<ReadonlyArray<SchemaCase>, CompilerError> = Effect.fnUntraced(
    function* (cases: Expression) {
      if (isAsExpression(cases)) {
        return yield* casesOf(cases.expression)
      }
      if (isIdentifier(cases) || isPropertyAccessExpression(cases)) {
        const initializer = yield* initializerOf(cases)
        return Option.isSome(initializer) ? yield* casesOf(initializer.value) : []
      }
      if (!isObjectLiteralExpression(cases)) {
        return []
      }
      return Array.flatten(
        yield* Effect.forEach(
          cases.properties,
          Effect.fnUntraced(function* (property) {
            if (isSpreadAssignment(property)) {
              return yield* casesOf(property.expression)
            }
            return isPropertyAssignment(property)
              ? [
                  {
                    name: property.name.getText(),
                    comment: commentOn(property),
                    fields: yield* fieldsOf(property.initializer)
                  }
                ]
              : []
          })
        )
      )
    }
  )

  /** What a schema is made of. */
  const bodyOf: (node: Expression) => Effect.Effect<SchemaBody, CompilerError> = Effect.fnUntraced(function* (
    node: Expression
  ) {
    if (isCallExpression(node) && isPropertyAccessExpression(node.expression)) {
      const { arguments: args, expression } = node
      const [first] = args
      const name = expression.name.text
      if (expression.expression.getText() !== "Schema") {
        if (Array.contains(["annotate", "annotateKey", "check"], name)) {
          return yield* bodyOf(expression.expression)
        }
      } else if (first !== undefined) {
        if (name === "Struct") {
          return SchemaBody.Fields({ fields: yield* fieldsOf(first) })
        }
        if (name === "StructWithRest") {
          return yield* bodyOf(first)
        }
        if (name === "TaggedUnion") {
          return SchemaBody.Cases({ cases: yield* casesOf(first) })
        }
      }
    }
    // Another name for a schema that has no page: what that one is made of.
    if (isPropertyAccessExpression(node) && node.expression.getText() !== "Schema") {
      const [place = Option.none()] = yield* names.ofNodes([node.name])
      const initializer = Option.isSome(place) ? Option.none() : yield* initializerOf(node.name)
      if (Option.isSome(initializer)) {
        return yield* bodyOf(initializer.value)
      }
    }
    return SchemaBody.Other({ type: yield* typeOf(node) })
  })

  /** The fields that a class is made with: `Schema.TaggedError<X>()("X", { … })`. */
  const classFields = Effect.fnUntraced(function* (node: Node) {
    if (!isClassDeclaration(node)) {
      return []
    }
    const base = Array.head(Array.flatMap(node.heritageClauses ?? [], ({ types }) => types))
    const made = Option.map(base, ({ expression }) => expression)
    const last = Option.flatMap(made, (each) => (isCallExpression(each) ? Array.last(each.arguments) : Option.none()))
    return Option.isSome(last) ? yield* fieldsOf(last.value) : []
  })

  /** The ways to give what a procedure takes, each with its fields. */
  const payloadOf: (node: Expression) => Effect.Effect<ReadonlyArray<ReadonlyArray<SchemaField>>, CompilerError> =
    Effect.fnUntraced(function* (node: Expression) {
      if (isCallExpression(node) && node.expression.getText() === "Schema.Union") {
        const ways = yield* Effect.forEach(yield* members(node.arguments[0]), (each) => payloadOf(each))
        return Array.flatten(ways)
      }
      if (isCallExpression(node)) {
        const body = yield* bodyOf(node)
        return Predicate.isTagged(body, "Fields") ? [body.fields] : []
      }
      return [yield* fieldsOf(node)]
    })

  /** What `Rpc.make("Run", { payload, success, error })` says, under whatever annotates it. */
  const procedureParts = Effect.fnUntraced(function* (node: Node) {
    const definition =
      isVariableDeclaration(node) && node.initializer !== undefined ? definitionIn(node.initializer) : undefined
    if (definition === undefined) {
      return { payload: [], success: [], error: [] }
    }
    const valueOf = (name: string) =>
      Array.findFirst(definition.properties, (each): Option.Option<Expression> =>
        isPropertyAssignment(each) && each.name.getText() === name ? Option.some(each.initializer) : Option.none()
      )
    const payload = valueOf("payload")
    const partsOf = Effect.fnUntraced(function* (name: string) {
      const value = valueOf(name)
      return Option.isSome(value) ? (yield* typeOf(value.value)).parts : []
    })
    return {
      payload: Option.isSome(payload) ? yield* payloadOf(payload.value) : [],
      success: yield* partsOf("success"),
      error: yield* partsOf("error")
    }
  })

  return { bodyOf, classFields, fieldsOf, typeOf, procedureParts, unread }
})
export type Schemas = Effect.Success<typeof makeSchemas>
