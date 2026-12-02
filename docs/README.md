# Documentation

[Project home](../README.md) · [Quickstart](../README.md#quickstart)

- [Installation](installation.md)
- [Commands and options](commands.md)
- [Authentication](authentication.md)
- [Configuration](configuration.md)
- [Agent presets](presets.md)
- [Sandbox and merge behavior](sandbox.md)
- [Run outputs and automation](operations.md), including the
  [pull request description](operations.md#pull-request-description) each run writes to
  `PR_DESCRIPTION.md`: a describer's narrative followed by verification, final-check,
  deviation and plan-outcome sections jig builds from recorded run state. An ordinary run
  keeps it as a local file; a GitHub issue run also publishes it as the pull request body.

## Architecture

The CLI reads the request and configuration, then runs planning, implementation,
and review in a Docker sandbox. The pipeline saves progress so a run can resume
and imports implementation commits into a dedicated Git branch. GitHub issue runs
can publish that branch as a pull request whose body is the run's
[pull request description](operations.md#pull-request-description).

[Interactive architecture map](https://ygrishajev.github.io/jig/architecture.html) · [Map source](architecture.html) · [Source ownership](ownership.md) · [Contributing](../CONTRIBUTING.md)
