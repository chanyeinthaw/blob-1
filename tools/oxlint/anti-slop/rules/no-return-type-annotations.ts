import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

export const noReturnTypeAnnotationsRule = defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Prefer inferred return types for function implementations." },
    messages: {
      returnAnnotation: "Infer this function's return type. Type predicates and assertion signatures are allowed; use a targeted suppression when recursion requires an annotation.",
    },
  },
  createOnce(context) {
    const checkFunction = (
      node: ESTree.Function | ESTree.ArrowFunctionExpression,
    ) => {
      if (!node.body || !node.returnType) return;
      if (node.returnType.typeAnnotation.type === "TSTypePredicate") return;
      context.report({ node: node.returnType, messageId: "returnAnnotation" });
    };
    return {
      FunctionDeclaration: checkFunction,
      FunctionExpression: checkFunction,
      ArrowFunctionExpression: checkFunction,
    };
  },
});
