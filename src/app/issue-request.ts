import type { RunId } from '../domain/run-id.js';
import type { Issue } from '../ports/github.js';

/** The request a run of `issue` starts from: the issue as it reads now, and where it came from. */
export function requestText(issue: Issue): string {
  return `# ${issue.title}\n\n${issue.body}\n\nSource: ${issue.url}\n`;
}

/** The command that resumes run `runId` of issue `issueNumber` instead of starting a fresh one. */
export function resumeCommand(issueNumber: number, runId: RunId): string {
  return `jig github implement --issue ${issueNumber} --id ${runId}`;
}
