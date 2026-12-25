/** The members of an object type, as an options argument, a model or a service has them. */
import { Array, Effect, Option, String } from "effect"
import type { Node, TypeNode } from "typescript/unstable/ast"
import {
  isExpressionWithTypeArguments,
  isInterfaceDeclaration,
  isIntersectionTypeNode,
  isLiteralTypeNode,
  isMethodSignatureDeclaration,
  isParenthesizedTypeNode,
  isPropertySignatureDeclaration,
  isStringLiteral,
  isTypeAliasDeclaration,
  isTypeLiteralNode,
  isTypeReferenceNode,
  isUnionTypeNode
} from "typescript/unstable/ast/is"
import { type Comment, readComment } from "./comments.ts"
import { Compiler, type CompilerError } from "./compiler.ts"
import { Returned, type Signature, signatureParts, signaturesIn } from "./signatures.ts"
import type { Part } from "./written.ts"

export interface Member {
  readonly name: string
  readonly optional: boolean
  readonly parts: ReadonlyArray<Part>
  readonly comment: Option.Option<Comment>
  /** The ways to call it, for a method. */
  readonly signatures: ReadonlyArray<Signature>
  /** Its type, as the source writes it. */
  readonly type?: TypeNode | undefined
}

/** Some members with a name of their own: a case of a union. */
export interface Case {
  readonly name: string
  readonly comment: Option.Option<Comment>
  readonly members: ReadonlyArray<Member>
}

const commentOn = (node: Node): Option.Option<Comment> =>
  Option.map(Array.last(node.jsDoc ?? []), (each) => readComment(each.getText()))

const nameOf = (node: Node): string => (isStringLiteral(node) ? node.text : node.getText())

const memberOf = (node: Node): Option.Option<Member> => {
  const comment = commentOn(node)
  if (Option.exists(comment, ({ isInternal }) => isInternal)) {
    return Option.none()
  }
  if (isPropertySignatureDeclaration(node)) {
    return Option.some({
      name: nameOf(node.name),
      optional: node.postfixToken !== undefined,
      parts: [node.type],
      comment,
      signatures: signaturesIn(node.type),
      type: node.type
    })
  }
  if (isMethodSignatureDeclaration(node) && node.type !== undefined) {
    const signature: Signature = {
      types: node.typeParameters ?? [],
      parameters: node.parameters,
      returns: Returned.Type({ type: node.type })
    }
    return Option.some({
      name: nameOf(node.name),
      optional: node.postfixToken !== undefined,
      parts: signatureParts(signature),
      comment,
      signatures: [signature]
    })
  }
  return Option.none()
}

const literals = (node: TypeNode | undefined): ReadonlyArray<string> =>
  node === undefined
    ? []
    : isUnionTypeNode(node)
      ? Array.flatMap(node.types, (each) => literals(each))
      : isLiteralTypeNode(node) && isStringLiteral(node.literal)
        ? [node.literal.text]
        : []

/** The cases of a union of objects, each by the `_tag` it has. */
const casesOf = (node: TypeNode): ReadonlyArray<Case> => {
  // `Data.TaggedEnum<{ … }>` has them by their names.
  if (isTypeReferenceNode(node) && node.typeName.getText() === "Data.TaggedEnum") {
    return Array.flatMap(node.typeArguments ?? [], (all) =>
      isTypeLiteralNode(all)
        ? Array.flatMap(all.members, (member) =>
            isPropertySignatureDeclaration(member) && isTypeLiteralNode(member.type)
              ? [
                  {
                    name: nameOf(member.name),
                    comment: commentOn(member),
                    members: Array.getSomes(Array.map(member.type.members, (field) => memberOf(field)))
                  }
                ]
              : []
          )
        : []
    )
  }
  if (!isUnionTypeNode(node)) {
    return []
  }
  const cases = Array.map(node.types, (each) => {
    const literal = isParenthesizedTypeNode(each) ? each.type : each
    const members = isTypeLiteralNode(literal)
      ? Array.filter(literal.members, (member) => isPropertySignatureDeclaration(member))
      : []
    const tag = Array.findFirst(members, (member) => nameOf(member.name) === "_tag")
    return Option.map(
      Option.flatMap(tag, (member) => Array.head(literals(member.type))),
      (name): Case => ({
        name,
        comment: commentOn(literal),
        members: Array.filter(
          Array.getSomes(Array.map(members, (member) => memberOf(member))),
          (field) => field.name !== "_tag"
        )
      })
    )
  })
  return Option.getOrElse(Option.all(cases), () => [])
}

export const makeMembers = Effect.gen(function* () {
  const compiler = yield* Compiler

  const declarationsOf = Effect.fnUntraced(function* (name: Node) {
    const [symbol = Option.none()] = yield* compiler.symbols([name])
    return Option.isSome(symbol) ? yield* compiler.declarations(symbol.value) : []
  })

  const all = Effect.fnUntraced(function* (nodes: ReadonlyArray<TypeNode>) {
    return Array.flatten(yield* Effect.forEach(nodes, (each) => ofType(each)))
  })

  const ofDeclaration: (node: Node) => Effect.Effect<ReadonlyArray<Member>, CompilerError> = Effect.fnUntraced(
    function* (node: Node) {
      if (isTypeAliasDeclaration(node)) {
        return yield* ofType(node.type)
      }
      if (!isInterfaceDeclaration(node)) {
        return []
      }
      const own = Array.getSomes(Array.map(node.members, (member) => memberOf(member)))
      const extended = yield* Effect.forEach(
        Array.flatMap(node.heritageClauses ?? [], ({ types }) => types),
        (each) => ofReference(each.expression, each.typeArguments ?? [])
      )
      const names = Array.map(own, ({ name }) => name)
      return [...Array.filter(Array.flatten(extended), ({ name }) => !Array.contains(names, name)), ...own]
    }
  )

  const ofReference: (
    name: Node,
    args: ReadonlyArray<TypeNode>
  ) => Effect.Effect<ReadonlyArray<Member>, CompilerError> = Effect.fnUntraced(function* (
    name: Node,
    args: ReadonlyArray<TypeNode>
  ) {
    const [first, second] = args
    const text = name.getText()
    if (first !== undefined && Array.contains(["Omit", "Pick", "Partial", "Readonly"], text)) {
      const inner = yield* ofType(first)
      const named = literals(second)
      return text === "Omit"
        ? Array.filter(inner, ({ name: own }) => !Array.contains(named, own))
        : text === "Pick"
          ? Array.filter(inner, ({ name: own }) => Array.contains(named, own))
          : text === "Partial"
            ? Array.map(inner, (member) => ({ ...member, optional: true }))
            : inner
    }
    const nodes = yield* declarationsOf(name)
    // The members of a type of Effect's are for Effect's documentation.
    return Array.some(nodes, (node) => String.includes(node.getSourceFile().fileName, "/node_modules/"))
      ? []
      : Array.flatten(yield* Effect.forEach(nodes, (node) => ofDeclaration(node)))
  })

  const ofType: (node: TypeNode) => Effect.Effect<ReadonlyArray<Member>, CompilerError> = Effect.fnUntraced(function* (
    node: TypeNode
  ) {
    if (isParenthesizedTypeNode(node)) {
      return yield* ofType(node.type)
    }
    if (isTypeLiteralNode(node)) {
      return Array.getSomes(Array.map(node.members, (member) => memberOf(member)))
    }
    if (isIntersectionTypeNode(node)) {
      return yield* all(node.types)
    }
    if (isTypeReferenceNode(node)) {
      return yield* ofReference(node.typeName, node.typeArguments ?? [])
    }
    return isExpressionWithTypeArguments(node) ? yield* ofReference(node.expression, node.typeArguments ?? []) : []
  })

  return { ofDeclaration, ofType, casesOf }
})
export type Members = Effect.Success<typeof makeMembers>
