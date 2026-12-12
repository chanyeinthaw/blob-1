import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

const lintDirective = /^\s*(?:eslint|oxlint)-(?:disable(?:-next-line|-line)?|enable)(?=\s|$)(?:\s+[\s\S]*)?$/u;
const effectDirective = /^\s*@effect-diagnostics(?:-next-line)?\s+(?:\w+|\*):(?:off|warning|error|message|suggestion|skip-file)(?:[ \t]+(?:\w+|\*):(?:off|warning|error|message|suggestion|skip-file))*(?:\s+--[\s\S]*)?\s*$/u;
const typeScriptLineDirective = /^\/?\s*@ts-(?:ignore|expect-error)(?=\s|:|$)/u;
const typeScriptBlockDirective = /^[/*\s]*@ts-(?:ignore|expect-error)(?=\s|:|$)/u;
const typeScriptFileDirective = /^\/?\s*@ts-(?:check|nocheck)(?=\s|:|$)/u;

function isAllowedComment(comment: ESTree.Comment, source: string) {
  if (/^\s*SAFETY:\s+\S/u.test(comment.value)) return true;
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

export const noCodeCommentsRule = defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Disallow code comments except SAFETY: justifications, compiler and linter suppression directives." },
    messages: {
      codeComment: "Remove this comment. Only SAFETY: justifications, Oxlint/ESLint suppression directives, TypeScript directives, and Effect diagnostics directives are allowed.",
    },
  },
  createOnce(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (isAllowedComment(comment, context.sourceCode.text)) continue;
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
