import { Result } from 'better-result';

import { messageOf } from '../../failures/messages.js';
import {
  ImageBuildFailed,
  type ImageBuildSpec,
  type SandboxImages,
} from '../../ports/sandbox-images.js';
import {
  type BuildCache,
  classifyBuild,
  classifyInspect,
  dockerBuildArguments,
  type DockerOutcome,
} from './docker-image-policy.js';

/** A docker command run to its end, with the outcome it produced. */
export type DockerCommand = (
  args: string[],
  options?: { input?: string; onOutput?: (chunk: string) => void },
) => Promise<DockerOutcome>;

export class DockerCommandImages implements SandboxImages {
  constructor(
    private readonly docker: DockerCommand,
    private readonly options: { cache?: BuildCache; onOutput?: (line: string) => void } = {},
  ) {}

  async labels(
    image: string,
  ): Promise<Result<Record<string, string> | undefined, ImageBuildFailed>> {
    const inspected = await runDocker(
      this.docker(['image', 'inspect', image, '--format', '{{json .Config.Labels}}']),
      `Could not ask docker about ${image}`,
    );
    if (inspected.isErr()) return Result.err(inspected.error);
    return classifyInspect(image, inspected.value);
  }

  async build(spec: ImageBuildSpec): Promise<Result<void, ImageBuildFailed>> {
    const build = this.docker(dockerBuildArguments(spec, this.options.cache), {
      input: spec.dockerfile,
      onOutput: this.options.onOutput,
    });
    const built = await runDocker(build, `Building ${spec.tag} failed`);
    if (built.isErr()) return Result.err(built.error);
    return classifyBuild(spec.tag, built.value);
  }
}

/** Awaiting the process should not reject with `reject: false`; if it does, the cause still reaches the operator. */
function runDocker<T>(
  process: PromiseLike<T>,
  message: string,
): Promise<Result<T, ImageBuildFailed>> {
  return Result.tryPromise({
    try: async () => process,
    catch: (cause) =>
      new ImageBuildFailed({ message: `${message}: ${messageOf(cause)}`, output: '' }),
  });
}
