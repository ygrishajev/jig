import { ESLintUtils, type TSESTree } from '@typescript-eslint/utils';

/** ESLint reads these labels as inline configuration, which `noInlineConfig` switches off. */
const LINT_DIRECTIVE = /^\s*(?:eslint(?:-[a-z]+)*|globals?|exported)(?:\s|$)/u;

/** A `@ts-` directive is an instruction to the compiler, not prose. */
const TYPESCRIPT_DIRECTIVE = /^\s*@ts-/u;

/** A Stryker directive switches mutation off for code a unit spec cannot meaningfully pin. */
const MUTATION_DIRECTIVE = /^\s*Stryker (?:disable|restore)\b/u;

/** The `review-inline` skill's temporary marker, removed by the fix it names. */
const REVIEW_MARKER = /^ TODO\(review-\d+\): /u;

/**
 * `.claude/rules/clean-code-over-comments.md`: the only comment is a JSDoc block. A shebang, a
 * `@ts-` directive, a Stryker directive and a review marker pass; a lint directive gets its own
 * message, because the config ignores it.
 */
export const noLineComments = ESLintUtils.RuleCreator.withoutDocs({
  meta: {
    type: 'suggestion',
    schema: [],
    messages: {
      comment:
        'Make the code say it: rename or extract a function. Only a /** */ JSDoc on a declaration may explain why.',
      directive: 'Inline lint config is off in jig: fix the code instead of disabling the rule.',
    },
  },
  defaultOptions: [],
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const messageId = problemWith(comment);
          if (messageId) context.report({ loc: comment.loc, messageId });
        }
      },
    };
  },
});

function problemWith(comment: TSESTree.Comment): 'comment' | 'directive' | undefined {
  if (isShebang(comment) || isJsDoc(comment) || isToolDirective(comment)) return undefined;
  if (LINT_DIRECTIVE.test(comment.value)) return 'directive';
  if (comment.type === 'Line' && REVIEW_MARKER.test(comment.value)) return undefined;
  return 'comment';
}

function isToolDirective(comment: TSESTree.Comment): boolean {
  return TYPESCRIPT_DIRECTIVE.test(comment.value) || MUTATION_DIRECTIVE.test(comment.value);
}

/** ESLint retypes a leading `#!` line as a `Shebang` comment, a type typescript-eslint does not declare. */
function isShebang(comment: TSESTree.Comment): boolean {
  return String(comment.type) === 'Shebang';
}

function isJsDoc(comment: TSESTree.Comment): boolean {
  return comment.type === 'Block' && comment.value.startsWith('*') && comment.value !== '*';
}
