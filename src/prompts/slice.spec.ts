import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { aSlice, aVerification } from '../../tests/support/builders.js';
import type { AddedLine, ReviewEvidence } from '../domain/review-evidence.js';
import {
  combinedReviewPrompt,
  commitRejectedFeedback,
  implementPrompt,
  nothingChangedFeedback,
  reviewPrompt,
  verifyFailedFeedback,
} from './slice.js';

describe('implementPrompt', () => {
  it('gives the implementer the slice title and description', () => {
    const slice = aSlice();

    const prompt = implementPrompt(slice);

    expect(prompt).toContain(slice.title);
    expect(prompt).toContain(slice.description);
  });

  it('gives a sent-back implementer the latest feedback and a first attempt none', () => {
    const feedback = faker.lorem.sentence();
    const slice = aSlice();
    const firstAttempt = implementPrompt(slice);
    const sentBack = implementPrompt({
      ...slice,
      lastFeedback: feedback,
      feedbackHistory: [feedback],
    });

    expect(sentBack).toContain(feedback);
    expect(firstAttempt).not.toContain(feedback);
  });

  it('presents the latest feedback before the earlier rounds, which run oldest first', () => {
    const rounds = [faker.lorem.sentence(), faker.lorem.sentence(), faker.lorem.sentence()];
    const { prompt } = setup({ rounds });

    expect(prompt.indexOf(rounds[2])).toBeLessThan(prompt.indexOf(rounds[0]));
    expect(prompt.indexOf(rounds[0])).toBeLessThan(prompt.indexOf(rounds[1]));
  });

  it('numbers each earlier round from one', () => {
    const rounds = [faker.lorem.sentence(), faker.lorem.sentence(), faker.lorem.sentence()];
    const { prompt } = setup({ rounds });

    expect(prompt).toContain(`1:\n${rounds[0]}`);
    expect(prompt).toContain(`2:\n${rounds[1]}`);
  });

  it.each([TAIL_LIMIT - 1, TAIL_LIMIT])(
    'keeps an earlier round of %i characters whole',
    (length) => {
      const earlier = faker.string.alphanumeric({ length });
      const { prompt } = setup({ rounds: [earlier, faker.lorem.sentence()] });

      expect(prompt).toContain(earlier);
      expect(prompt).not.toContain(`…${earlier}`);
    },
  );

  it('cuts an earlier round past the limit to its marked tail', () => {
    const earlier = faker.string.alphanumeric({ length: TAIL_LIMIT + 1 });
    const { prompt } = setup({ rounds: [earlier, faker.lorem.sentence()] });

    expect(prompt).toContain(`…${earlier.slice(-TAIL_LIMIT)}`);
    expect(prompt).not.toContain(earlier);
  });

  it('gives the implementer the supplied verify command and renders no command without one', () => {
    const command = `npm run ${faker.lorem.slug()}`;

    expect(implementPrompt(aSlice(), command)).toContain(command);
    expect(implementPrompt(aSlice())).not.toContain(String(undefined));
  });

  function setup(input: { rounds: string[] }) {
    const slice = {
      ...aSlice(),
      lastFeedback: input.rounds[input.rounds.length - 1],
      feedbackHistory: input.rounds,
    };
    return { slice, prompt: implementPrompt(slice) };
  }
});

describe('nothingChangedFeedback', () => {
  it('repeats the feedback the empty attempt was meant to address, only when there was some', () => {
    const feedback = faker.lorem.sentence();
    const slice = aSlice();

    const withFeedback = nothingChangedFeedback({ ...slice, lastFeedback: feedback });
    const withoutFeedback = nothingChangedFeedback(slice);

    expect(withFeedback).toContain(feedback);
    expect(withoutFeedback).not.toContain(feedback);
  });
});

describe('commitRejectedFeedback', () => {
  it('carries the hook output', () => {
    const output = failure();

    expect(commitRejectedFeedback(output)).toContain(output);
  });
});

describe('verifyFailedFeedback', () => {
  it('names the command and ends with its trimmed output', () => {
    const command = `npm run ${faker.lorem.slug()}`;
    const output = failure();

    const feedback = verifyFailedFeedback(command, `\n  ${output}\n\n`);

    expect(feedback).toContain(command);
    expect(feedback.endsWith(`\n${output}`)).toBe(true);
  });

  it.each([TAIL_LIMIT - 1, TAIL_LIMIT])('keeps output of %i characters whole', (length) => {
    const output = faker.string.alphanumeric({ length });

    const feedback = verifyFailedFeedback(`npm run ${faker.lorem.slug()}`, output);

    expect(feedback.endsWith(`\n${output}`)).toBe(true);
    expect(feedback).not.toContain(`…${output}`);
  });

  it('cuts output past the limit to its marked tail', () => {
    const output = faker.string.alphanumeric({ length: TAIL_LIMIT + 1 });

    const feedback = verifyFailedFeedback(`npm run ${faker.lorem.slug()}`, output);

    expect(feedback.endsWith(`\n…${output.slice(-TAIL_LIMIT)}`)).toBe(true);
  });

  it('trims the output before measuring it against the limit', () => {
    const output = faker.string.alphanumeric({ length: TAIL_LIMIT });

    const feedback = verifyFailedFeedback(`npm run ${faker.lorem.slug()}`, `${output}\n\n\n`);

    expect(feedback.endsWith(`\n${output}`)).toBe(true);
  });
});

describe('reviewPrompt', () => {
  it('gives the reviewer the slice and the range it reviews', () => {
    const slice = aSlice();
    const reviewedRange = range();

    const prompt = reviewPrompt(slice, reviewedRange, noEvidence());

    expect(prompt).toContain(slice.title);
    expect(prompt).toContain(slice.description);
    expect(prompt).toContain(reviewedRange);
  });

  it('lists each protected file the commits touch with how it changed', () => {
    const evidence = someEvidence();

    const lines = reviewPrompt(aSlice(), range(), evidence).split('\n');

    for (const { path, kind } of evidence.protectedChanges) {
      expect(lines.find((line) => line.includes(path))).toContain(kind);
    }
  });

  it('lists each added line that switches a check off at its file and line, also when no protected file changed', () => {
    const disablingLines = [
      aDisablingLine('// eslint-disable-next-line'),
      aDisablingLine('it.skip('),
    ];

    const lines = reviewPrompt(aSlice(), range(), { protectedChanges: [], disablingLines }).split(
      '\n',
    );

    expect(lines.filter(isListItem)).toEqual(
      disablingLines.map(({ path, line, text }) => `- ${path}:${line}: ${text}`),
    );
  });

  it('lists nothing when the commits changed no protected file and added no line that switches a check off', () => {
    const lines = reviewPrompt(aSlice(), range(), noEvidence()).split('\n');

    expect(lines.filter(isListItem)).toEqual([]);
  });

  it('states the verify command recorded for the range it reviews', () => {
    const reviewedRange = range();
    const command = `npm run ${faker.lorem.slug()}`;
    const slice = aSlice({ verification: aVerification({ command }) });

    const lines = reviewPrompt(slice, reviewedRange, noEvidence()).split('\n');

    expect(lines.find((line) => line.includes(command))).toContain(reviewedRange);
  });

  function range() {
    return `${faker.git.commitSha()}..${faker.git.commitSha()}`;
  }
});

describe('combinedReviewPrompt', () => {
  it('carries the slice, its recorded verification and review evidence beside the request and its plan', () => {
    const command = `npm run ${faker.lorem.slug()}`;
    const slice = aSlice({ verification: aVerification({ command }) });
    const reviewedRange = `${faker.git.commitSha()}..${faker.git.commitSha()}`;
    const evidence = someEvidence();
    const request = `# ${faker.lorem.sentence()}\n\n${faker.lorem.paragraph()}`;
    const plan = `# Plan\n\n## Step 1 — ${faker.lorem.sentence()}\n`;

    const prompt = combinedReviewPrompt({
      slice,
      range: reviewedRange,
      evidence,
      request,
      plan,
    });

    for (const value of [slice.title, slice.description, reviewedRange, command, request, plan]) {
      expect(prompt).toContain(value);
    }
    for (const { path } of evidence.protectedChanges) expect(prompt).toContain(path);
    for (const { path, line, text } of evidence.disablingLines) {
      expect(prompt.split('\n')).toContain(`- ${path}:${line}: ${text}`);
    }
    expect(prompt.indexOf(request)).toBeLessThan(prompt.indexOf(plan));
  });
});

function isListItem(line: string): boolean {
  return line.startsWith('- ');
}

function noEvidence(): ReviewEvidence {
  return { protectedChanges: [], disablingLines: [] };
}

function someEvidence(): ReviewEvidence {
  return {
    protectedChanges: [
      { path: `${faker.lorem.slug()}.spec.ts`, kind: 'modified' },
      { path: `.github/workflows/${faker.lorem.slug()}.yml`, kind: 'deleted' },
    ],
    disablingLines: [aDisablingLine('// eslint-disable-next-line'), aDisablingLine('it.skip(')],
  };
}

function aDisablingLine(marker: string): AddedLine {
  return {
    path: `src/${faker.lorem.slug()}.ts`,
    line: faker.number.int({ min: 1, max: 500 }),
    text: `  ${marker} ${faker.lorem.sentence()}`,
  };
}

function failure() {
  return faker.lorem.paragraph();
}

/** How much of an earlier round or a verify output the prompts keep, from its end. */
const TAIL_LIMIT = 3000;
