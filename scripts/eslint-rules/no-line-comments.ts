import { ESLintUtils, type TSESTree } from '@typescript-eslint/utils';

/** ESLint reads these labels as inline configuration, which `noInlineConfig` switches off. */
const LINT_DIRECTIVE = /^\s*(?:eslint(?:-[a-z]+)*|globals?|exported)(?:\s|$)/u;

/** A triple-slash reference is an instruction to the compiler, not prose. */
const TRIPLE_SLASH_REFERENCE = /^\/\s*<reference\s/u;

/** The `review-inline` skill's temporary marker, removed by the fix it names. */
const REVIEW_MARKER = /^ TODO\(review-\d+\): /u;

/**
 * `.claude/rules/clean-code-over-comments.md`: the only comment is a JSDoc block. A shebang, a
 * triple-slash reference and a review marker pass; a lint directive gets its own message, because
 * the config ignores it.
 */
export const noLineComments = ESLintUtils.RuleCreator.withoutDocs({
  meta: {
    type: 'suggestion',
    schema: [],
    messages: {
      comment:
        'Say it with a name or an extracted function; keep a real why as a /** */ JSDoc on the declaration.',
      directive: 'Lint directives have no effect: fix the code instead of suppressing the rule.',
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
  if (isShebang(comment) || isJsDoc(comment)) return undefined;
  if (LINT_DIRECTIVE.test(comment.value)) return 'directive';
  if (comment.type === 'Line' && isExemptLine(comment.value)) return undefined;
  return 'comment';
}

function isExemptLine(text: string): boolean {
  return TRIPLE_SLASH_REFERENCE.test(text) || REVIEW_MARKER.test(text);
}

/** ESLint retypes a leading `#!` line as a `Shebang` comment, a type typescript-eslint does not declare. */
function isShebang(comment: TSESTree.Comment): boolean {
  return String(comment.type) === 'Shebang';
}

function isJsDoc(comment: TSESTree.Comment): boolean {
  return comment.type === 'Block' && comment.value.startsWith('*') && comment.value !== '*';
}
