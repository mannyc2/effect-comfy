/** One export of the library, read from its source, its types and the value it has. */
import { Array, Effect, Option, Predicate, Record, Schema, String } from "effect"
import type { Markdown } from "effect/ui/html"
import type { ClassDeclaration, Expression, Node, TypeNode } from "typescript/unstable/ast"
import {
  isArrowFunction,
  isCallExpression,
  isClassDeclaration,
  isGetAccessorDeclaration,
  isInterfaceDeclaration,
  isObjectLiteralExpression,
  isPropertyAssignment,
  isTypeAliasDeclaration,
  isTypeLiteralNode,
  isTypeQueryNode,
  isTypeReferenceNode,
  isUnionTypeNode,
  isVariableDeclaration
} from "typescript/unstable/ast/is"
import type { Code, Line, Token } from "../../src/data/Doc.ts"
import type { Channels, Field, Fields, Kind } from "../../src/reference/Data.ts"
import { makeChannels, type Read } from "./channels.ts"
import { type Comment, readComment } from "./comments.ts"
import { Compiler } from "./compiler.ts"
import { documentOf, type Find, takeOut } from "./docs.ts"
import type { Exported, Module } from "./library.ts"
import { makeMembers, type Member } from "./members.ts"
import { Names, placeOf } from "./names.ts"
import { makeSchemas, memberParts, objectParts, type SchemaBody, type SchemaField } from "./schemas.ts"
import { declarationOf, Returned, returnParts, type Signature, signatureParts, typeList } from "./signatures.ts"
import { subjects } from "./subjects.ts"
import { casesOf, fieldsOf, type Procedure, type Said, saidOf, type Values } from "./values.ts"
import { makeWriter, omitted, type Part } from "./written.ts"

interface List {
  readonly name?: string
  readonly items: ReadonlyArray<string>
}

/** An export by itself, before the others say how they use it. */
export interface Entry {
  readonly to: string
  /** Where a mention of it leads: to another module, when this one passes on what that one has. */
  readonly origin: string
  readonly name: string
  readonly module: Module
  readonly kind: Kind
  readonly category: string
  readonly since: string
  readonly source: Exported["source"]
  readonly comment: Comment
  readonly docs: Markdown.Document
  readonly shape: Option.Option<Code>
  readonly channels: Option.Option<Channels>
  /** What a plain function gives. */
  readonly returns: Option.Option<Line>
  readonly takes: ReadonlyArray<Fields>
  readonly has: ReadonlyArray<Fields>
  readonly lists: ReadonlyArray<List>
  readonly procedure: Option.Option<Procedure>
}

/** What differs by the kind of an export. */
type Body = Pick<Entry, "kind" | "shape" | "channels" | "returns" | "takes" | "has" | "lists">

/** How many characters a line of code has on a page. */
const width = 62

const nothing: Omit<Body, "kind"> = {
  shape: Option.none(),
  channels: Option.none(),
  returns: Option.none(),
  takes: [],
  has: [],
  lists: []
}

/** What a class extends, as it is called: `Context.Service<X, { … }>()("key")`. */
const baseOf = (node: ClassDeclaration): Option.Option<Expression> =>
  Option.map(
    Array.head(Array.flatMap(node.heritageClauses ?? [], ({ types }) => types)),
    ({ expression }) => expression
  )

const classKinds: ReadonlyArray<readonly [begins: string, kind: Kind]> = [
  ["Context.Service", "service"],
  ["Schema.TaggedError", "error"],
  ["RpcMiddleware.Service", "middleware"],
  ["Context.Reference", "reference"],
  ["Schema.", "model"]
]

// With everything at once, as a dual API is called outside a pipe. One for an Effect and for a Stream has two.
const fullOf = (signatures: ReadonlyArray<Signature>): ReadonlyArray<Signature> => {
  const most = Math.max(0, ...Array.map(signatures, ({ parameters }) => parameters.length))
  return Array.filter(signatures, ({ parameters }) => parameters.length === most)
}

const mainOf = (signatures: ReadonlyArray<Signature>): Option.Option<Signature> => Array.head(fullOf(signatures))

const block = (members: ReadonlyArray<ReadonlyArray<Part>>): ReadonlyArray<Part> => [
  "{\n",
  ...Array.flatMap(members, (member) => [...member, "\n"]),
  "}"
]

const union = (members: ReadonlyArray<ReadonlyArray<Part>>): ReadonlyArray<Part> =>
  Array.flatMap(members, (member, index) => (index === 0 ? member : [" | ", ...member]))

/** The token has that text, and maybe spaces around it. */
const isJust = (token: Token | undefined, text: string) => token !== undefined && String.trim(token.text) === text

// The question mark after its name says that an option can be left out.
const withoutUndefined = (line: Line, isOptional: boolean): Line => {
  const [bar, last] = line.slice(-2)
  if (!isOptional || !isJust(last, "undefined") || !isJust(bar, "|")) {
    return line
  }
  const kept = line.slice(0, -2)
  return isJust(kept.at(-1), "") ? kept.slice(0, -1) : kept
}

const fieldParts = (fields: ReadonlyArray<SchemaField>) => Array.map(fields, (field) => memberParts(field))

const docsOf = (comment: Option.Option<Comment>, said: Option.Option<Said>, find: Find) =>
  Option.map(
    Option.orElse(
      Option.filter(
        Option.map(comment, ({ text }) => text),
        (text) => text !== ""
      ),
      () => Option.flatMap(said, ({ description }) => description)
    ),
    (text) => documentOf(text, find)
  )

const listed = (items: ReadonlyArray<string>): ReadonlyArray<List> =>
  Array.isReadonlyArrayEmpty(items) ? [] : [{ items }]

// What a list in the comment says of a field is said beside the field.
const placed = (groups: ReadonlyArray<Fields>, found: ReadonlyMap<string, Markdown.Document>) => {
  const docsAt = (name: string | undefined, docs: Markdown.Document | undefined) => {
    const own = docs ?? (name === undefined ? undefined : found.get(name))
    return own === undefined ? {} : { docs: own }
  }
  return Array.map(groups, (group): Fields => ({
    ...group,
    ...docsAt(group.name, group.docs),
    fields: Array.map(group.fields, (field) => ({ ...field, ...docsAt(field.name, field.docs) }))
  }))
}

export const makeExports = Effect.fnUntraced(function* (values: Values) {
  const compiler = yield* Compiler
  const names = yield* Names
  const writer = yield* makeWriter
  const channels = yield* makeChannels
  const schemas = yield* makeSchemas
  const members = yield* makeMembers

  const typeAt = (node: Node) =>
    Effect.map(
      Effect.flatMap(
        compiler.ask((checker) => checker.getTypeAtLocation(node)),
        (type) => compiler.textOf(type)
      ),
      (text) => String.replaceAll(text, /\breadonly (?=[\w$"[\]]+\??:)/g, "")
    )

  // The name of a function's result that the source leaves to the compiler.
  const inferred = Effect.fnUntraced(function* (node: Node) {
    if (!isVariableDeclaration(node) || node.initializer === undefined || !isArrowFunction(node.initializer)) {
      return Option.none<Signature>()
    }
    const written = node.initializer
    const declared = yield* compiler.ask((checker) => checker.getSignatureFromDeclaration(written))
    const returned =
      declared === undefined ? undefined : yield* compiler.ask((checker) => checker.getReturnTypeOfSignature(declared))
    const text = yield* compiler.textOf(returned)
    const signature: Signature = {
      types: written.typeParameters ?? [],
      parameters: written.parameters,
      // What a type is made with says little when the compiler writes all of it out.
      returns: Returned.Text({ text: text.length < 120 ? text : String.replace(text, /<[\s\S]*$/, `<${omitted}>`) })
    }
    return Option.some(signature)
  })

  const fieldOf = Effect.fnUntraced(function* (
    member: Pick<Member, "name" | "optional" | "parts" | "comment"> & {
      readonly signatures?: ReadonlyArray<Signature>
      readonly type?: TypeNode | undefined
    },
    said: Option.Option<Said>,
    find: Find
  ) {
    const checks = Option.match(said, { onNone: () => [], onSome: (each) => each.checks })
    // What a method returns, or what the member is by itself.
    const returned = Option.orElse(
      Option.map(
        Option.flatMap(Option.fromNullishOr(member.signatures), (each) => mainOf(each)),
        ({ returns }) => returns
      ),
      () => Option.map(Option.fromNullishOr(member.type), (type) => Returned.Type({ type }))
    )
    const field: Field = {
      name: member.name,
      optional: member.optional,
      type: withoutUndefined(yield* writer.line(member.parts), member.optional),
      ...Record.getSomes({ docs: docsOf(member.comment, said, find) }),
      ...Record.getSomes({ since: Option.flatMap(member.comment, ({ since }) => since) }),
      ...Record.getSomes({ channels: Option.isSome(returned) ? yield* channelsOf(returned.value) : Option.none() }),
      ...(Array.isReadonlyArrayEmpty(checks) ? {} : { checks })
    }
    return field
  })

  const schemaFields = (fields: ReadonlyArray<SchemaField>, value: unknown, find: Find) => {
    const own = fieldsOf(value)
    return Effect.forEach(fields, (field) =>
      fieldOf(
        field,
        Option.map(Record.get(own, field.name), (schema) => saidOf(schema)),
        find
      )
    )
  }

  const memberFields = (all: ReadonlyArray<Member>, find: Find) =>
    Effect.forEach(all, (member) => fieldOf(member, Option.none(), find))

  const laid = Effect.fnUntraced(function* (read: Read) {
    if (Predicate.isTagged(read, "Layer")) {
      return read
    }
    const { _tag, fails, gives, needs } = read
    const given: Channels = { _tag, gives: yield* writer.line(gives), fails, needs }
    return given
  })

  const channelsOf = Effect.fnUntraced(function* (returned: Returned) {
    const read = yield* channels.ofReturned(returned)
    return Option.isSome(read) ? Option.some(yield* laid(read.value)) : Option.none<Channels>()
  })

  /** The arguments of a function, each with its options. The other `ways` to call it can take another type there. */
  const argumentsOf = Effect.fnUntraced(function* (
    { parameters }: Signature,
    ways: ReadonlyArray<Signature>,
    find: Find
  ) {
    return yield* Effect.forEach(
      parameters,
      Effect.fnUntraced(function* ({ initializer, name, questionToken, type }, index) {
        const types = Array.dedupeWith(
          Array.flatMap(ways, (way) => Option.toArray(Option.fromNullishOr(way.parameters[index]?.type))),
          (one: TypeNode, other: TypeNode) => one.getText() === other.getText()
        )
        const text = name.getText()
        const isNamed = /^[\w$]+$/.test(text)
        // What is worked on has a page of its own. Options are read where they are given.
        const isOptions =
          !isNamed || /options|settings|definition/i.test(text) || (type !== undefined && !isTypeReferenceNode(type))
        const argument: Fields = {
          name: isNamed ? text : "options",
          type: yield* writer.line(
            Array.isReadonlyArrayEmpty(types) ? [yield* typeAt(name)] : union(Array.map(types, (each) => [each]))
          ),
          ...(questionToken !== undefined || initializer !== undefined ? { optional: true as const } : {}),
          fields: type !== undefined && isOptions ? yield* memberFields(yield* members.ofType(type), find) : []
        }
        return argument
      })
    )
  })

  const constant = (name: string, parts: ReadonlyArray<Part>) =>
    Effect.asSome(writer.block([name, ": ", ...parts], { lead: "let ", width }))

  const typed = (parts: ReadonlyArray<Part>) => Effect.asSome(writer.block(parts, { lead: "", width }))

  const placesOf = Effect.fnUntraced(function* (nodes: ReadonlyArray<Node>) {
    const places = yield* Effect.forEach(nodes, (node) =>
      Effect.map(writer.line([node]), (line) => Array.getSomes(Array.map(line, ({ to }) => Option.fromNullishOr(to))))
    )
    // A list of names, and not of types made with them.
    return Array.every(places, ({ length }) => length === 1) ? Array.flatten(places) : []
  })

  /** A type or a schema that is a choice between names lists what they are. */
  const choices = Effect.fnUntraced(function* (body: Option.Option<SchemaBody>, type: Option.Option<Node>) {
    if (Option.isSome(body) && Predicate.isTagged(body.value, "Other")) {
      const { parts } = body.value.type
      const nodes = Array.filter(parts, (part) => !Predicate.isString(part))
      const isUnion = Array.every(parts, (part) => !Predicate.isString(part) || part === " | ")
      const line = isUnion && nodes.length > 1 ? yield* writer.line(parts) : []
      return listed(Array.getSomes(Array.map(line, ({ to }) => Option.fromNullishOr(to))))
    }
    return Option.isSome(type) && isTypeAliasDeclaration(type.value) && isUnionTypeNode(type.value.type)
      ? listed(yield* placesOf(type.value.type.types))
      : []
  })

  const modelOf = Effect.fnUntraced(function* (
    name: string,
    initializer: Expression,
    type: Option.Option<Node>,
    value: unknown,
    find: Find
  ) {
    const body = yield* schemas.bodyOf(initializer)
    const lead = Option.isSome(type) ? [`type ${name} = `] : [`${name}: Schema<`]
    const close = Option.isSome(type) ? [] : [">"]
    const write = (parts: ReadonlyArray<Part>) =>
      Option.isSome(type) ? typed([...lead, ...parts]) : constant(name, ["Schema<", ...parts, ...close])
    if (Predicate.isTagged(body, "Fields")) {
      return {
        shape: yield* write(block(fieldParts(body.fields))),
        has: [{ fields: yield* schemaFields(body.fields, value, find) }],
        lists: []
      }
    }
    if (Predicate.isTagged(body, "Cases")) {
      const cases = casesOf(value)
      return {
        shape: yield* write(union(Array.map(body.cases, ({ fields, name: tag }) => objectParts(fields, tag)))),
        has: yield* Effect.forEach(
          body.cases,
          Effect.fnUntraced(function* ({ comment, fields, name: tag }) {
            const schema = Option.getOrUndefined(Record.get(cases, tag))
            const each: Fields = {
              name: tag,
              ...Record.getSomes({ docs: docsOf(comment, Option.none(), find) }),
              fields: yield* schemaFields(fields, schema, find)
            }
            return each
          })
        ),
        lists: []
      }
    }
    return { shape: yield* write(body.type.parts), has: [], lists: yield* choices(Option.some(body), type) }
  })

  const classOf = Effect.fnUntraced(function* (name: string, node: ClassDeclaration, value: unknown, find: Find) {
    const base = baseOf(node)
    const text = Option.match(base, { onNone: () => "", onSome: (each) => each.getText() })
    const kind = Array.findFirst(classKinds, ([begins]) => String.startsWith(text, begins))
    const procedures = values.proceduresOf(value)
    if (Option.isSome(procedures)) {
      const own = procedures.value
      const lists = Array.filter(
        Array.map(subjects, ({ name: title, procedures: calls }) => ({
          name: title,
          items: Array.getSomes(Array.map(calls, (each) => Record.get(own, each)))
        })),
        ({ items }) => items.length > 0
      )
      return { ...nothing, kind: "group", lists } satisfies Body
    }
    if (Option.isNone(base) || Option.isNone(kind)) {
      return { ...nothing, kind: "constant" } satisfies Body
    }
    const [, found] = kind.value
    const call = isCallExpression(base.value) ? base.value : undefined
    if (found === "service") {
      const made = call !== undefined && isCallExpression(call.expression) ? call.expression : call
      const service = made?.typeArguments?.[1]
      const own = service === undefined ? [] : yield* members.ofType(service)
      return {
        ...nothing,
        kind: found,
        shape:
          service === undefined
            ? Option.none()
            : yield* constant(
                name,
                isTypeLiteralNode(service) ? block(Array.map(own, (member) => memberParts(member))) : [service]
              ),
        has: Array.isReadonlyArrayEmpty(own) ? [] : [{ fields: yield* memberFields(own, find) }]
      } satisfies Body
    }
    if (found === "reference") {
      return {
        ...nothing,
        kind: found,
        shape: yield* constant(name, [call?.typeArguments?.[0] ?? "unknown"])
      } satisfies Body
    }
    if (found === "middleware") {
      const definition = Array.findFirst(call?.arguments ?? [], (each) => isObjectLiteralExpression(each))
      const error = Option.flatMap(definition, ({ properties }) =>
        Array.findFirst(properties, (each) => isPropertyAssignment(each) && each.name.getText() === "error")
      )
      const items =
        Option.isSome(error) && isPropertyAssignment(error.value) ? yield* placesOf([error.value.initializer]) : []
      return {
        ...nothing,
        kind: found,
        lists: Array.isReadonlyArrayEmpty(items) ? [] : [{ name: "Adds to how a call can fail", items }]
      } satisfies Body
    }
    const fields = yield* schemas.classFields(node)
    const getters = Array.getSomes(
      Array.map(node.members, (member) => {
        const comment = Option.map(Array.last(member.jsDoc ?? []), (each) => readComment(each.getText()))
        return isGetAccessorDeclaration(member) &&
          member.type !== undefined &&
          Option.exists(comment, ({ text: said }) => said !== "")
          ? Option.some({ name: member.name.getText(), optional: false, parts: [member.type], comment })
          : Option.none()
      })
    )
    const made = call !== undefined && isCallExpression(call.expression) ? call.expression : call
    const own = [
      ...(yield* schemaFields(fields, value, find)),
      ...(yield* Effect.forEach(getters, (getter) => fieldOf(getter, Option.none(), find)))
    ]
    return {
      ...nothing,
      kind: found,
      shape: yield* typed([
        `class ${name} `,
        ...(found === "error" && made !== undefined ? ["extends ", made.expression, " "] : []),
        ...block([
          ...(found === "error" ? [[`_tag: "${name}"`]] : []),
          ...fieldParts(fields),
          ...Array.map(getters, (getter) => memberParts(getter))
        ])
      ]),
      has: Array.isReadonlyArrayEmpty(own) ? [] : [{ fields: own }]
    } satisfies Body
  })

  const typeOf = Effect.fnUntraced(function* (name: string, node: Node, find: Find) {
    const own = yield* members.ofDeclaration(node)
    if (isInterfaceDeclaration(node)) {
      const written = Array.filter(node.members, (member) => !/@internal/.test(member.jsDoc?.at(-1)?.getText() ?? ""))
      return {
        ...nothing,
        kind: "type",
        shape: yield* typed([
          `interface ${name}`,
          ...typeList(node.typeParameters ?? []),
          ...Array.flatMap(node.heritageClauses ?? [], (each) => [" ", each]),
          " ",
          ...block(Array.map(written, (member) => [member]))
        ]),
        has: Array.isReadonlyArrayEmpty(own) ? [] : [{ fields: yield* memberFields(own, find) }]
      } satisfies Body
    }
    if (!isTypeAliasDeclaration(node)) {
      return { ...nothing, kind: "type" } satisfies Body
    }
    const { type, typeParameters = [] } = node
    const cases = members.casesOf(type)
    return {
      ...nothing,
      kind: "type",
      shape: yield* typed([
        `type ${name}`,
        ...typeList(typeParameters),
        " = ",
        ...(isTypeLiteralNode(type) ? block(Array.map(type.members, (member) => [member])) : [type])
      ]),
      has: Array.isReadonlyArrayNonEmpty(cases)
        ? yield* Effect.forEach(
            cases,
            Effect.fnUntraced(function* ({ comment, members: inside, name: called }) {
              const each: Fields = {
                name: called,
                ...Record.getSomes({ docs: docsOf(comment, Option.none(), find) }),
                fields: yield* memberFields(inside, find)
              }
              return each
            })
          )
        : Array.isReadonlyArrayEmpty(own)
          ? []
          : [{ fields: yield* memberFields(own, find) }],
      lists: yield* choices(Option.none(), Option.some(node))
    } satisfies Body
  })

  const procedureOf = Effect.fnUntraced(function* (name: string, node: Node, procedure: Procedure, find: Find) {
    const { error, payload, success } = yield* schemas.procedureParts(node)
    const gives = Array.isReadonlyArrayEmpty(success) ? ["void"] : success
    const isOptional = Array.every(payload, (way) => Array.every(way, ({ optional }) => optional))
    const effect = yield* Effect.orDie(names.ofEffect(procedure.isStream ? "Stream.Stream" : "Effect.Effect"))
    const tag = procedure.isStream ? "Stream" : "Effect"
    return {
      ...nothing,
      kind: "procedure",
      shape: yield* constant(name, [
        "(",
        ...(Array.isReadonlyArrayEmpty(payload)
          ? []
          : [isOptional ? "payload?: " : "payload: ", ...union(Array.map(payload, (way) => objectParts(way)))]),
        ") => ",
        Option.match(effect, { onNone: () => tag, onSome: (to) => ({ text: tag, to }) }),
        "<",
        ...gives,
        ...(Array.isReadonlyArrayEmpty(error) ? [] : [", ", ...error]),
        ">"
      ]),
      channels: Option.some<Channels>({
        _tag: tag,
        gives: yield* writer.line(gives),
        fails: { names: procedure.errors, open: false },
        needs: { names: [], open: false }
      }),
      takes: yield* Effect.forEach(
        payload,
        Effect.fnUntraced(function* (each) {
          const way: Fields = { fields: yield* schemaFields(each, procedure.payload, find) }
          return way
        })
      )
    } satisfies Body
  })

  const valueBody = Effect.fnUntraced(function* (name: string, node: Node, find: Find) {
    const { signatures, type } = declarationOf(node)
    const main = Option.orElse(mainOf(signatures), () => Option.none<Signature>())
    const guessed = Option.isNone(type) ? yield* inferred(node) : Option.none<Signature>()
    const signature = Option.orElse(main, () => guessed)
    if (Option.isSome(signature)) {
      const { value } = signature
      const read = yield* channelsOf(value.returns)
      return {
        ...nothing,
        kind: Option.exists(read, ({ _tag }) => _tag === "Layer") ? "layer" : "function",
        shape: yield* constant(
          name,
          Option.getOrElse(type, () => signatureParts(value))
        ),
        channels: read,
        returns: Option.isNone(read) ? Option.some(yield* writer.line(returnParts(value.returns))) : Option.none(),
        takes: yield* argumentsOf(value, Option.isSome(main) ? fullOf(signatures) : [value], find)
      } satisfies Body
    }
    const read = yield* channels.ofValue(node)
    if (Option.isSome(read)) {
      return {
        ...nothing,
        kind: Predicate.isTagged(read.value, "Layer") ? "layer" : "effect",
        shape: yield* constant(name, Option.isSome(type) ? type.value : [yield* typeAt(node)]),
        channels: Option.some(yield* laid(read.value))
      } satisfies Body
    }
    const reference = isVariableDeclaration(node) ? node.initializer : undefined
    if (
      reference !== undefined &&
      isCallExpression(reference) &&
      reference.expression.getText() === "Context.Reference"
    ) {
      const parts = reference.typeArguments?.[0]
      return {
        ...nothing,
        kind: "reference",
        shape: yield* constant(name, [parts ?? "unknown"])
      } satisfies Body
    }
    return {
      ...nothing,
      kind: "constant",
      shape: yield* constant(name, Option.isSome(type) ? type.value : [yield* typeAt(node)])
    } satisfies Body
  })

  const bodyOf = Effect.fnUntraced(function* (module: Module, { name, nodes }: Exported, find: Find) {
    const value = values.valueOf(module.entry, module.isSpread ? undefined : module.name, name)
    const type = Array.findFirst(nodes, (each) => isInterfaceDeclaration(each) || isTypeAliasDeclaration(each))
    const written = Array.findFirst(nodes, (each) => !isInterfaceDeclaration(each) && !isTypeAliasDeclaration(each))
    if (Option.isNone(written)) {
      return Option.isSome(type) ? yield* typeOf(name, type.value, find) : ({ ...nothing, kind: "type" } satisfies Body)
    }
    const node = written.value
    if (isClassDeclaration(node)) {
      return yield* classOf(name, node, value, find)
    }
    const procedure = values.procedureOf(value)
    if (Option.isSome(procedure)) {
      return yield* procedureOf(name, node, procedure.value, find)
    }
    if (
      Schema.isSchema(value) &&
      isVariableDeclaration(node) &&
      node.initializer !== undefined &&
      node.type === undefined
    ) {
      return {
        ...nothing,
        kind: "model",
        ...(yield* modelOf(name, node.initializer, type, value, find))
      } satisfies Body
    }
    // Constructors with the name of the type that they make: it says what there is to make.
    if (Option.isSome(type) && isTypeAliasDeclaration(type.value) && !isTypeQueryNode(type.value.type)) {
      return yield* typeOf(name, type.value, find)
    }
    return yield* valueBody(name, node, find)
  })

  return Effect.fnUntraced(function* (module: Module, exported: Exported) {
    const find = names.inComment(module)
    const body: Body = yield* bodyOf(module, exported, find)
    const value = values.valueOf(module.entry, module.isSpread ? undefined : module.name, exported.name)
    const procedure = values.procedureOf(value)
    const text =
      exported.comment.text === ""
        ? Option.getOrElse(
            Option.flatMap(procedure, ({ description }) => description),
            () => ""
          )
        : exported.comment.text
    const known = Array.flatMap([...body.takes, ...body.has], ({ fields, name }) => [
      ...(name === undefined ? [] : [name]),
      ...Array.map(fields, (field) => field.name)
    ])
    // A case of its own, such as `Slider`, is not what another module or Effect calls so.
    const findOther: Find = (code) => (Array.contains(known, code) ? Option.none() : find(code))
    const { document, found } = takeOut(
      documentOf(text, (code) => findOther(code)),
      known
    )
    const entry: Entry = {
      ...body,
      to: placeOf(module, exported.name),
      origin: names.originOf(module, exported),
      name: exported.name,
      module,
      category: Option.getOrElse(exported.comment.category, () => "models"),
      since: Option.getOrElse(
        Option.orElse(exported.comment.since, () => module.comment.since),
        () => "0.0.0"
      ),
      source: exported.source,
      comment: exported.comment,
      docs: document,
      takes: placed(body.takes, found),
      has: placed(body.has, found),
      procedure
    }
    return entry
  })
})
