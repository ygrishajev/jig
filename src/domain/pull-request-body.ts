import type { RunState } from './run-state.js';

/**
 * The run's described pull request body with every closing directive reduced to its bare issue
 * reference, or nothing before the run is described. The body gathers text from the describer,
 * templates, plans and reviewer feedback, and any of them can name an issue to close; only the
 * publisher decides which issue a pull request closes.
 */
export function pullRequestBody(state: RunState): string | undefined {
  return state.prDescription?.replace(CLOSING_DIRECTIVE, '');
}

const CLOSING_KEYWORD = String.raw`close[sd]?|fix(?:e[sd])?|resolve[sd]?`;

const ISSUE_REFERENCE = String.raw`(?:[\w.-]+\/[\w.-]+)?#\d+|https?:\/\/[^\s/]+\/[\w.-]+\/[\w.-]+\/issues\/\d+`;

/**
 * A closing keyword as a whole word with its colon or spacing, matched only where a complete
 * issue reference follows, so the reference and the rest of the line stay. A reference that runs on
 * through a dot or hyphen into more characters (`#12.5`, `#12-abc`) is not complete.
 */
const CLOSING_DIRECTIVE = new RegExp(
  String.raw`(?<![\p{L}\p{N}_])(?:${CLOSING_KEYWORD})(?:[ \t]*:[ \t]*|[ \t]+)(?=(?:${ISSUE_REFERENCE})(?![\p{L}\p{N}_\/]|[.-][\p{L}\p{N}_]))`,
  'giu',
);
