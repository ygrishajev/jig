# Documentation

[Project home](../README.md) · [Quickstart](../README.md#quickstart)

- [Installation](installation.md)
- [Commands and options](commands.md)
- [Authentication](authentication.md)
- [Configuration](configuration.md)
- [Agent presets](presets.md)
- [Sandbox and merge behavior](sandbox.md)
- [Run outputs and automation](operations.md), including the
  [pull request description](operations.md#pull-request-description) a run writes to
  `PR_DESCRIPTION.md` when it completes the description step. The description has a describer's narrative. Verification, final-check,
  deviation and plan-outcome sections follow it. jig builds these sections from recorded run
  state. An ordinary run keeps the description as a local file. A GitHub issue run also
  publishes it as the pull request body.

## Architecture

The CLI reads the request and configuration, then runs planning, implementation,
and review in a Docker sandbox. The pipeline saves progress so a run can resume
and imports implementation commits into a dedicated Git branch. GitHub issue runs
can publish that branch as a pull request whose body is the run's
[pull request description](operations.md#pull-request-description).

[Interactive architecture map](https://ygrishajev.github.io/jig/architecture.html) · [Map source](architecture.html) · [Source ownership](ownership.md) · [Contributing](../CONTRIBUTING.md)
