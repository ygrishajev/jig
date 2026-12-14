import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { aSlice, aVerification } from '../../tests/support/builders.js';
import type { ChangedFile } from '../domain/protected-paths.js';
import type { Slice } from '../domain/slice.js';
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

  it('brings guidance with the latest feedback that a first attempt does not get', () => {
    const feedback = faker.lorem.sentence();
    const slice = aSlice();
    const firstAttempt = implementPrompt(slice);
    const sentBack = implementPrompt({
      ...slice,
      lastFeedback: feedback,
      feedbackHistory: [feedback],
    });

    const added = linesOnlyIn(sentBack, firstAttempt);

    expect(added).toContain(feedback);
    expect(added.length).toBeGreaterThan(1);
    expect(linesOnlyIn(firstAttempt, sentBack)).toEqual([]);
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

  it('introduces the earlier rounds once, with the first of them', () => {
    const [first, second, latest] = [
      faker.lorem.sentence(),
      faker.lorem.sentence(),
      faker.lorem.sentence(),
    ];
    const slice = aSlice();
    const onlyLatest = setup({ slice, rounds: [latest] }).prompt;
    const oneEarlier = setup({ slice, rounds: [first, latest] }).prompt;
    const twoEarlier = setup({ slice, rounds: [first, second, latest] }).prompt;

    const addedByFirstRound = linesOnlyIn(oneEarlier, onlyLatest);
    const addedBySecondRound = linesOnlyIn(twoEarlier, oneEarlier);

    expect(addedByFirstRound).toContain(first);
    expect(addedBySecondRound).toContain(second);
    expect(addedByFirstRound.length).toBeGreaterThan(addedBySecondRound.length);
    expect(linesOnlyIn(onlyLatest, oneEarlier)).toEqual([]);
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

  it('replaces fallback guidance when a verify command is supplied', () => {
    const command = `npm run ${faker.lorem.slug()}`;
    const slice = aSlice();
    const withCommand = implementPrompt(slice, command);

    const fallback = linesOnlyIn(implementPrompt(slice), withCommand);

    expect(fallback).not.toEqual([]);
    expect(fallback.join('\n')).not.toContain(String(undefined));
    expect(withCommand).toContain(command);
    for (const line of fallback) expect(withCommand).not.toContain(line);
  });

  function setup(input: { rounds: string[]; slice?: Slice }) {
    const slice = {
      ...(input.slice ?? aSlice()),
      lastFeedback: input.rounds[input.rounds.length - 1],
      feedbackHistory: input.rounds,
    };
    return { slice, prompt: implementPrompt(slice) };
  }
});

describe('nothingChangedFeedback', () => {
  it('repeats the feedback the empty attempt was meant to address, with guidance of its own', () => {
    const feedback = faker.lorem.sentence();
    const slice = aSlice();

    const withFeedback = nothingChangedFeedback({ ...slice, lastFeedback: feedback });
    const withoutFeedback = nothingChangedFeedback(slice);

    const added = linesOnlyIn(withFeedback, withoutFeedback);

    expect(added).toContain(feedback);
    expect(added.length).toBeGreaterThan(1);
    expect(linesOnlyIn(withoutFeedback, withFeedback)).toEqual([]);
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

    const prompt = reviewPrompt(slice, reviewedRange, []);

    expect(prompt).toContain(slice.title);
    expect(prompt).toContain(slice.description);
    expect(prompt).toContain(reviewedRange);
  });

  it('lists each protected file the commits touch with how it changed', () => {
    const changes = protectedChanges();

    const lines = reviewPrompt(aSlice(), range(), changes).split('\n');

    for (const { path, kind } of changes) {
      expect(lines.find((line) => line.includes(path))).toContain(kind);
    }
  });

  it('adds guidance about protected files only when the commits touch some', () => {
    const slice = aSlice();
    const reviewedRange = range();
    const changes = protectedChanges();

    const touched = reviewPrompt(slice, reviewedRange, changes);
    const untouched = reviewPrompt(slice, reviewedRange, []);

    expect(linesOnlyIn(touched, untouched).length).toBeGreaterThan(changes.length);
    expect(linesOnlyIn(untouched, touched)).toEqual([]);
  });

  it('replaces the absent-verification guidance with the command recorded for the range', () => {
    const slice = aSlice({ verification: undefined });
    const reviewedRange = range();
    const command = `npm run ${faker.lorem.slug()}`;
    const withResult = reviewPrompt(
      { ...slice, verification: aVerification({ command }) },
      reviewedRange,
      [],
    );

    const absentGuidance = linesOnlyIn(reviewPrompt(slice, reviewedRange, []), withResult);

    expect(absentGuidance).not.toEqual([]);
    expect(withResult.split('\n').find((line) => line.includes(command))).toContain(reviewedRange);
    for (const line of absentGuidance) expect(withResult).not.toContain(line);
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

    const prompt = combinedReviewPrompt({
      slice,
      range: reviewedRange,
      protectedChanges: changes,
      request,
      plan,
    });

    for (const value of [slice.title, slice.description, reviewedRange, command, request, plan]) {
      expect(prompt).toContain(value);
    }
    for (const { path } of changes) expect(prompt).toContain(path);
    expect(prompt.indexOf(request)).toBeLessThan(prompt.indexOf(plan));
  });
});

function linesOnlyIn(text: string, other: string): string[] {
  const otherLines = new Set(other.split('\n'));
  return text.split('\n').filter((line) => !otherLines.has(line));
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
