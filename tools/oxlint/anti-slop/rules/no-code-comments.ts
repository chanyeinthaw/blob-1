import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

const lintDirective = /^\s*(?:eslint|oxlint)-(?:disable(?:-next-line|-line)?|enable)(?=\s|$)(?:\s+[\s\S]*)?$/u;
const effectDirective = /^\s*@effect-diagnostics(?:-next-line)?\s+(?:\w+|\*):(?:off|warning|error|message|suggestion|skip-file)(?:[ \t]+(?:\w+|\*):(?:off|warning|error|message|suggestion|skip-file))*(?:\s+--[\s\S]*)?\s*$/u;
const typeScriptLineDirective = /^\/?\s*@ts-(?:ignore|expect-error)(?=\s|:|$)/u;
const typeScriptBlockDirective = /^[/*\s]*@ts-(?:ignore|expect-error)(?=\s|:|$)/u;
const typeScriptFileDirective = /^\/?\s*@ts-(?:check|nocheck)(?=\s|:|$)/u;
const safetyComment = /\bSAFETY\s*:/u;

const assertionOwnerKinds = new Set([
  "ExpressionStatement",
  "PropertyDefinition",
  "ReturnStatement",
  "ThrowStatement",
  "VariableDeclaration",
]);

type TypeAssertion = ESTree.TSAsExpression | ESTree.TSTypeAssertion;
type AstNode = ESTree.Node & { [key: string]: unknown };

function isAllowedComment(comment: ESTree.Comment, source: string) {
  if (comment.type === "Shebang") return true;
  if (lintDirective.test(comment.value) || effectDirective.test(comment.value)) return true;
  if (comment.type === "Block") {
    return typeScriptBlockDirective.test(comment.value);
  }
  if (typeScriptLineDirective.test(comment.value)) return true;
  return (
    typeScriptFileDirective.test(comment.value) &&
    /^\s*(?:(?:#![^\n]*|\/\/[^\n]*|\/\*[\s\S]*?\*\/)\s*)*$/u.test(
      source.slice(0, comment.start),
    )
  );
}

function isConstAssertion(node: TypeAssertion): boolean {
  return (
    node.typeAnnotation.type === "TSTypeReference" &&
    node.typeAnnotation.typeName.type === "Identifier" &&
    node.typeAnnotation.typeName.name === "const"
  );
}

function collectTypeAssertions(root: ESTree.Program): Array<TypeAssertion> {
  const assertions: Array<TypeAssertion> = [];
  const visit = (value: unknown) => {
    if (typeof value !== "object" || value === null) return;
    if (Array.isArray(value)) {
      for (const child of value) visit(child);
      return;
    }
    const node = value as AstNode;
    if (
      (node.type === "TSAsExpression" || node.type === "TSTypeAssertion") &&
      !isConstAssertion(node as TypeAssertion)
    ) {
      assertions.push(node as TypeAssertion);
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === "parent" || key === "loc" || key === "range") continue;
      visit(child);
    }
  };
  visit(root.body);
  return assertions;
}

const commentKey = (comment: ESTree.Comment) => `${comment.start}:${comment.end}`;

export const noCodeCommentsRule = defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Disallow code comments except compiler and linter suppression directives." },
    messages: {
      codeComment: "Remove this comment. Only Oxlint/ESLint suppression directives, TypeScript directives, Effect diagnostics directives, declaration-file comments, and SAFETY comments attached to type assertions are allowed.",
    },
  },
  createOnce(context) {
    return {
      Program(program) {
        if (context.filename.endsWith(".d.ts")) return;

        const comments = context.sourceCode.getAllComments();
        const safetyComments = new Map(
          comments
            .filter(comment => safetyComment.test(comment.value))
            .map(comment => [commentKey(comment), comment] as const),
        );
        const attachedSafetyComments = new Set<string>();

        if (safetyComments.size > 0) {
          for (const assertion of collectTypeAssertions(program)) {
            let current: ESTree.Node = assertion;
            while (true) {
              for (const comment of context.sourceCode.getCommentsBefore(current)) {
                if (
                  comment.end <= assertion.start &&
                  safetyComments.has(commentKey(comment))
                ) {
                  attachedSafetyComments.add(commentKey(comment));
                }
              }
              if (assertionOwnerKinds.has(current.type) || current.parent.type === "Program") {
                break;
              }
              current = current.parent;
            }
          }
        }

        for (const comment of comments) {
          if (isAllowedComment(comment, context.sourceCode.text)) continue;
          if (
            safetyComment.test(comment.value) &&
            attachedSafetyComments.has(commentKey(comment))
          ) {
            continue;
          }
          context.report({
            loc: {
              start: context.sourceCode.getLocFromIndex(comment.start),
              end: context.sourceCode.getLocFromIndex(comment.end),
            },
            messageId: "codeComment",
          });
        }
      },
    };
  },
});
