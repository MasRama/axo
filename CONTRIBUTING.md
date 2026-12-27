# Contributing

Open an issue first for changes to the public API. Small fixes can go straight to a pull request. Report vulnerabilities as [SECURITY.md](./SECURITY.md) describes, not in an issue.

## Setup

You need Linux, [Blood](https://github.com/anomalyco/blood) 0.0.24, Clang 16 or newer, lld, OpenSSL and Node 24.

```sh
git config core.hooksPath .githooks
scripts/verify
```

`scripts/verify` checks the code, runs the tests and compares axo with axios. The hook runs it before each push.

## Compare with axios

`conformance/cases.mjs` lists requests as axios configs, with what the server answers. `conformance/run.mjs` sends each one with axios and with axo, and compares what reached the server and what the caller got.

```sh
blood build conformance.main -o conformance/axo-conformance
cd conformance
npm ci
node run.mjs --only redirect --verbose
```

A difference that cannot be fixed in axo gets a `known` reason in its case and a line in the README. It still counts as different.

## Pull requests

- One pull request solves one whole problem, with its cases, tests and documentation.
- Branch from `main`: `feat/...`, `fix/...`, `docs/...`.
- The title is a [Conventional Commit](https://www.conventionalcommits.org/). It becomes the commit on `main` and, for `feat:` and `fix:`, a line in the changelog.
- Commits are signed. `main` takes squash merges with green CI only.

## Releases

release-please keeps a release pull request open with the next version and changelog. Merging it tags the release. Do not edit versions or the changelog by hand.

Contributions are licensed under the [MIT License](./LICENSE).
