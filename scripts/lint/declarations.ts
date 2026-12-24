/**
 * Reads the call signatures of the functions a `.d.ts` file declares, for
 * the `no-point-free` rule, which asks them whether a call of one of
 * Effect's functions gives back a function: a dual called data-last,
 * `String.split(",")`, or a curried function, `String.replace("a", "b")`;
 * and for `data-first`, which asks whether such a call has a form that takes
 * its data first, `String.split(s, ",")`.
 *
 * A dual's overloads are the call signatures of its type,
 * `{ (f): (self) => B; (self, f): B; }`. A named type (`fn.Traced`) gives none.
 */
import { Array, Data, Predicate } from "effect"
import type { ParamPattern, TSType, TSTypeName } from "oxc-parser"
import { property } from "./nodes.ts"
import { type Links, declaredIn, linksOf, statementsOf } from "./syntax.ts"

export interface Signature {
  readonly minArguments: number
  readonly maxArguments: number
  readonly returnsFunction: boolean
  /**
   * Whether the first parameter is the data the function works on, which
   * Effect names `self` in a dual's data-first overload. `Layer.effect(tag,
   * effect)` and `Layer.effect(tag)(effect)` take their first argument first
   * in both forms, so it is no dual to call data-first.
   */
  readonly selfFirst: boolean
}

/**
 * What a module declares under a name. `from` is an import path as the file
 * spells it, `./Parser.ts`, or `""` for the file itself.
 */
export type Declaration = Data.TaggedEnum<{
  Function: { readonly signatures: ReadonlyArray<Signature> }
  /** Another declaration under a new name: `typeof Parser.is`, `export { is } from "./Parser.ts"`. */
  Alias: { readonly from: string; readonly path: ReadonlyArray<string> }
  Namespace: { readonly from: string }
}>

export const Declaration = Data.taggedEnum<Declaration>()

export interface Module {
  readonly declarations: ReadonlyMap<string, Declaration>
  // The modules `export * from` passes on, for a name the file does not declare.
  readonly reexports: ReadonlyArray<string>
}

const isNamed = (parameter: ParamPattern | undefined, name: string): boolean =>
  parameter?.type === "Identifier" && parameter.name === name

const isRest = (parameter: ParamPattern): boolean => parameter.type === "RestElement"

// `a?: A`. The parser's types say a parameter's `optional` is never true, though it is here.
const isOptional = (parameter: ParamPattern): boolean => property(parameter, "optional") === true

const signatureOf = (declared: ReadonlyArray<ParamPattern>, returns: TSType | undefined): Signature => {
  // `this` types the receiver; a caller passes no argument for it.
  const parameters = Array.filter(declared, (parameter) => !isNamed(parameter, "this"))
  return {
    minArguments: Array.filter(parameters, (parameter) => !isRest(parameter) && !isOptional(parameter)).length,
    maxArguments: Array.some(parameters, (parameter) => isRest(parameter)) ? Infinity : parameters.length,
    returnsFunction: returns?.type === "TSFunctionType",
    selfFirst: isNamed(parameters[0], "self")
  }
}

/**
 * The signatures of a `const`'s type: an arrow's, the call signatures of an
 * object type, or those of each part of an intersection, `((f) => g) & ((self, f) => b)`.
 */
export const signaturesOfType = (type: TSType): Array<Signature> => {
  if (type.type === "TSFunctionType") {
    return [signatureOf(type.params, type.returnType.typeAnnotation)]
  }
  if (type.type === "TSIntersectionType") {
    return Array.flatMap(type.types, (part) => signaturesOfType(part))
  }
  return type.type === "TSTypeLiteral"
    ? Array.flatMap(type.members, (member) =>
        member.type === "TSCallSignatureDeclaration"
          ? [signatureOf(member.params, member.returnType?.typeAnnotation)]
          : []
      )
    : []
}

const pathOf = (name: TSTypeName): ReadonlyArray<string> =>
  name.type === "TSQualifiedName"
    ? [...pathOf(name.left), name.right.name]
    : name.type === "Identifier"
      ? [name.name]
      : []

/** What `path` names in a module that imports `imports`: another module's declaration, or one of its own. */
const aliasOf = ([head = "", ...rest]: ReadonlyArray<string>, imports: Links["imports"]): Declaration => {
  const [from, name] = imports.get(head) ?? ["", head]
  const path = name === "*" ? rest : [name, ...rest]
  return Array.isReadonlyArrayEmpty(path) ? Declaration.Namespace({ from }) : Declaration.Alias({ from, path })
}

/** A module's declarations, read from its `.d.ts` text. */
export const moduleOf = (text: string): Module => {
  const statements = statementsOf(text, "dts")
  const { exports, imports, reexports } = linksOf(statements)
  const declarations = new Map<string, Declaration>()
  for (const { name, node } of declaredIn(statements)) {
    if (node.type !== "VariableDeclarator") {
      const known = declarations.get(name)
      const overloads = Predicate.isTagged(known, "Function") ? known.signatures : []
      const signature = signatureOf(node.params, node.returnType?.typeAnnotation)
      declarations.set(name, Declaration.Function({ signatures: [...overloads, signature] }))
      continue
    }
    const type = node.id.typeAnnotation?.typeAnnotation
    declarations.set(
      name,
      // `typeof Parser.is` names another declaration.
      type?.type === "TSTypeQuery" && type.exprName.type !== "TSImportType" && type.typeArguments === null
        ? aliasOf(pathOf(type.exprName), imports)
        : Declaration.Function({ signatures: type === undefined ? [] : signaturesOfType(type) })
    )
  }
  for (const [exported, [from, name]] of exports) {
    declarations.set(
      exported,
      from === ""
        ? aliasOf([name], imports)
        : name === "*"
          ? Declaration.Namespace({ from })
          : Declaration.Alias({ from, path: [name] })
    )
  }
  return { declarations, reexports }
}

/**
 * Whether a call with `argumentCount` arguments gives back a function: every
 * signature that takes that many returns one. A dual whose data-last form has
 * optional parameters can take the same count both ways; it is left alone.
 */
export const givesFunction = (signatures: ReadonlyArray<Signature>, argumentCount: number): boolean => {
  const taking = Array.filter(signatures, (s) => s.minArguments <= argumentCount && argumentCount <= s.maxArguments)
  return Array.isReadonlyArrayNonEmpty(taking) && Array.every(taking, (s) => s.returnsFunction)
}
