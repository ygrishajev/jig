import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { anAddedLine, aSlice, aVerification } from '../../tests/support/builders.js';
import type { ChangedFile } from '../domain/protected-paths.js';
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

    const prompt = reviewPrompt(slice, reviewedRange, noChanges());

    expect(prompt).toContain(slice.title);
    expect(prompt).toContain(slice.description);
    expect(prompt).toContain(reviewedRange);
  });

  it('lists each protected file the commits touch with how it changed', () => {
    const changes = protectedChanges();

    const lines = reviewPrompt(aSlice(), range(), {
      ...noChanges(),
      protectedChanges: changes,
    }).split('\n');

    for (const { path, kind } of changes) {
      expect(lines.find((line) => line.includes(path))).toContain(kind);
    }
  });

  it('lists each switched-off check with its file and line, and says to reject it unless the slice needs it', () => {
    const hits = [anAddedLine({ text: '// @ts-ignore' }), anAddedLine({ text: 'it.only(x)' })];

    const prompt = reviewPrompt(aSlice(), range(), { ...noChanges(), switchedOffChecks: hits });

    for (const { path, line, text } of hits) expect(prompt).toContain(`- ${path}:${line}: ${text}`);
    expect(prompt).toContain('reject the slice with feedback naming that file and line');
  });

  it('leaves out the switched-off checks section when no line switches one off', () => {
    const prompt = reviewPrompt(aSlice(), range(), noChanges());

    expect(prompt).not.toContain('switch a check off');
  });

  it('states the verify command recorded for the range it reviews', () => {
    const reviewedRange = range();
    const command = `npm run ${faker.lorem.slug()}`;
    const slice = aSlice({ verification: aVerification({ command }) });

    const lines = reviewPrompt(slice, reviewedRange, noChanges()).split('\n');

    expect(lines.find((line) => line.includes(command))).toContain(reviewedRange);
  });

  function range() {
    return `${faker.git.commitSha()}..HEAD`;
  }
});

describe('combinedReviewPrompt', () => {
  it('carries the slice, its recorded verification and protected files beside the request and its plan', () => {
    const command = `npm run ${faker.lorem.slug()}`;
    const slice = aSlice({ verification: aVerification({ command }) });
    const reviewedRange = `${faker.git.commitSha()}..HEAD`;
    const changes = protectedChanges();
    const request = `# ${faker.lorem.sentence()}\n\n${faker.lorem.paragraph()}`;
    const plan = `# Plan\n\n## Step 1 — ${faker.lorem.sentence()}\n`;

    const hit = anAddedLine({ text: '// eslint-disable-next-line' });

    const prompt = combinedReviewPrompt({
      slice,
      range: reviewedRange,
      protectedChanges: changes,
      switchedOffChecks: [hit],
      request,
      plan,
    });

    for (const value of [slice.title, slice.description, reviewedRange, command, request, plan]) {
      expect(prompt).toContain(value);
    }
    for (const { path } of changes) expect(prompt).toContain(path);
    expect(prompt).toContain(`- ${hit.path}:${hit.line}: ${hit.text}`);
    expect(prompt.indexOf(request)).toBeLessThan(prompt.indexOf(plan));
  });
});

function noChanges() {
  return { protectedChanges: [], switchedOffChecks: [] };
}

function protectedChanges(): ChangedFile[] {
  return [
    { path: `${faker.lorem.slug()}.spec.ts`, kind: 'modified' },
    { path: `.github/workflows/${faker.lorem.slug()}.yml`, kind: 'deleted' },
  ];
}

function failure() {
  return faker.lorem.paragraph();
}

/** How much of an earlier round or a verify output the prompts keep, from its end. */
const TAIL_LIMIT = 3000;
