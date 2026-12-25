/** What an export is declared to be: the parts of its type, its arguments and what it returns. */
import { Array, Data, Option } from "effect"
import type {
  Expression,
  Node,
  ParameterDeclaration,
  TypeNode,
  TypeParameterDeclaration
} from "typescript/unstable/ast"
import {
  isArrowFunction,
  isCallExpression,
  isCallSignatureDeclaration,
  isFunctionDeclaration,
  isFunctionExpression,
  isFunctionTypeNode,
  isIdentifier,
  isParenthesizedTypeNode,
  isTypeLiteralNode,
  isTypeReferenceNode,
  isVariableDeclaration
} from "typescript/unstable/ast/is"
import type { Part } from "./written.ts"

/** One way to call a function. */
export interface Signature {
  readonly types: ReadonlyArray<TypeParameterDeclaration>
  readonly parameters: ReadonlyArray<ParameterDeclaration>
  readonly returns: Returned
}

/**
 * What a function returns: a type as written, the three types of a generator
 * that `Effect.fn` makes an effect of, or what the compiler says for one that
 * leaves it out.
 */
export type Returned = Data.TaggedEnum<{
  Text: { readonly text: string }
  Type: { readonly type: TypeNode }
  Effect: { readonly channels: ReadonlyArray<TypeNode> }
}>
export const Returned = Data.taggedEnum<Returned>()

interface FunctionLike {
  readonly typeParameters?: ReadonlyArray<TypeParameterDeclaration> | undefined
  readonly parameters: ReadonlyArray<ParameterDeclaration>
  readonly type?: TypeNode | undefined
}

const signatureOf = ({ parameters, type, typeParameters = [] }: FunctionLike): Option.Option<Signature> =>
  Option.map(Option.fromNullishOr(type), (returned) => ({
    types: typeParameters,
    parameters,
    returns: Returned.Type({ type: returned })
  }))

// `Effect.fnUntraced(function* (…): Effect.fn.Return<A, E, R> { … })`, without anything that changes the effect after it.
const generated = (expression: Expression): Option.Option<Signature> => {
  if (!isCallExpression(expression)) {
    return Option.none()
  }
  const made = /^Effect\.(?:fnUntraced|fn(?:\(.*\))?)$/s.test(expression.expression.getText())
  const [body, ...others] = expression.arguments
  if (!made || body === undefined || others.length > 0 || !isFunctionExpression(body)) {
    return Option.none()
  }
  const { parameters, type, typeParameters = [] } = body
  return type !== undefined && isTypeReferenceNode(type) && type.typeName.getText() === "Effect.fn.Return"
    ? Option.some({
        types: typeParameters,
        parameters,
        returns: Returned.Effect({ channels: type.typeArguments ?? [] })
      })
    : Option.none()
}

const bare = (type: TypeNode): TypeNode => (isParenthesizedTypeNode(type) ? bare(type.type) : type)

/** The ways to call what has this type. A dual API has two. */
export const signaturesIn = (type: TypeNode): ReadonlyArray<Signature> => {
  const inner = bare(type)
  return isFunctionTypeNode(inner)
    ? Option.toArray(signatureOf(inner))
    : isTypeLiteralNode(inner)
      ? Array.getSomes(
          Array.map(
            Array.filter(inner.members, (member) => isCallSignatureDeclaration(member)),
            (member) => signatureOf(member)
          )
        )
      : []
}

export interface Declaration {
  /** The type, as far as the source writes it. */
  readonly type: Option.Option<ReadonlyArray<Part>>
  readonly signatures: ReadonlyArray<Signature>
}

const list = (nodes: ReadonlyArray<Part>, [open, close]: readonly [string, string]): ReadonlyArray<Part> => [
  open,
  ...Array.flatMap(nodes, (node, index) => (index === 0 ? [node] : [", ", node])),
  close
]

/** Type parameters with their angle brackets, if there are any. */
export const typeList = (nodes: ReadonlyArray<Part>): ReadonlyArray<Part> =>
  nodes.length === 0 ? [] : list(nodes, ["<", ">"])

const parameterParts = (parameter: ParameterDeclaration): ReadonlyArray<Part> => {
  const { dotDotDotToken, initializer, name, questionToken, type } = parameter
  return [
    dotDotDotToken === undefined ? "" : "...",
    isIdentifier(name) ? name.text : "options",
    ...(type === undefined && initializer !== undefined
      ? [" = ", initializer]
      : [
          questionToken !== undefined || initializer !== undefined ? "?" : "",
          ...(type === undefined ? [] : [": ", type])
        ])
  ]
}

const effect: Part = { text: "Effect", to: "https://effect.website/docs/v4/api/effect/Effect#Effect" }

export const returnParts = (returned: Returned): ReadonlyArray<Part> =>
  Returned.$match(returned, {
    Text: ({ text }): ReadonlyArray<Part> => [text],
    Type: ({ type }) => [type],
    Effect: ({ channels }) => [effect, ...typeList(channels)]
  })

export const signatureParts = ({ parameters, returns, types }: Signature): ReadonlyArray<Part> => [
  ...typeList(types),
  "(",
  ...Array.flatMap(parameters, (parameter, index) => [index === 0 ? "" : ", ", ...parameterParts(parameter)]),
  ") => ",
  ...returnParts(returns)
]

const fromSignatures = (signatures: ReadonlyArray<Signature>): Declaration => ({
  type: Option.map(Array.head(signatures), (first) => signatureParts(first)),
  signatures
})

/** Reads a constant or a function. */
export const declarationOf = (node: Node): Declaration => {
  if (isFunctionDeclaration(node)) {
    return fromSignatures(Option.toArray(signatureOf(node)))
  }
  if (!isVariableDeclaration(node)) {
    return { type: Option.none(), signatures: [] }
  }
  const { initializer, type } = node
  if (type !== undefined) {
    return { type: Option.some([type]), signatures: signaturesIn(type) }
  }
  return initializer === undefined
    ? { type: Option.none(), signatures: [] }
    : fromSignatures(Option.toArray(isArrowFunction(initializer) ? signatureOf(initializer) : generated(initializer)))
}
