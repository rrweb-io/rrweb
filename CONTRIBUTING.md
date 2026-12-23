# Contributing to rrweb

We want to make contributing to this project as easy and transparent as
possible.

## Our Development Process

The majority of development on rrweb will occur through GitHub. Accordingly,
the process for contributing will follow standard GitHub protocol.

## Pull Requests

We actively welcome your pull requests (PRs)!

1. Fork the repo and create your branch from `main`.
2. If you've added code that should be tested, add tests
3. Ensure the test suite passes or ask for help as to why tests are failing
4. We use [changesets](https://github.com/changesets/changesets/blob/main/docs/intro-to-using-changesets.md) to enable you to easily document your PR so that it can be packaged up into the next release. A github plugin will prompt you to fill in your changeset if you haven't already done so.
5. If you've changed APIs, update the documentation.
6. Make sure your code lints and typechecks.

See the [rrweb replay skill](https://github.com/rrweb-io/rrweb/tree/main/skills) for recording and attaching
browser proof with a coding agent.

Create changesets with `yarn changeset`. When a changeset releases `rrweb`, this
command also adds `@rrweb/record` or `@rrweb/replay` if the corresponding source in
`packages/rrweb/src/record/` or `packages/rrweb/src/replay/` changed. The added entry
uses the `rrweb` release type and preserves any existing wrapper entries.
Adding entries normalizes the YAML header; put explanatory notes in the summary.
Changes are compared with the merge base of `origin/main` when available, otherwise
`main`, including local changes. Use `yarn changeset --since <branch>` when
targeting another branch, such as `next`.
If `origin` is your fork, fetch the upstream repository and use
`yarn changeset --since upstream/main` to compare with its current base.
If you create a changeset another way, run `yarn changeset:sync` before committing.
It accepts the same `--since <branch>` option. CI checks pull requests for missing
entries without modifying the branch. Empty changesets remain empty.

## Issues

We use GitHub issues to track public bugs. Please ensure your description is
clear and has sufficient instructions to be able to reproduce the issue.

## Run locally

- Install dependencies and set up the Prettier pre-commit hook: `yarn install`
- Build all packages: (in `/`) `yarn build:all` or `yarn dev`
- Run recorder on a website: (in `/packages/rrweb`) `yarn repl`
- Run a cobrowsing/mirroring session locally: (in `/packages/rrweb`) `yarn live-stream`
- Build individual packages: `yarn build` or `yarn dev`
- Test: `yarn test` or `yarn test:watch`
- WebKit (Safari engine) tests: `yarn test:webkit` (in `/packages/rrweb-snapshot`)

### WebKit tests

`test/webkit-monkey-patched.test.ts` is excluded from the regular `yarn test` run because it requires a Playwright WebKit browser binary. It is run separately via `yarn test:webkit` in `packages/rrweb-snapshot`.

**macOS** — install the browser once, then run directly:

```sh
npx playwright install webkit
yarn test:webkit
```

**Linux** — system library dependencies vary by distro. The most reliable approach is Docker (requires Docker to be installed):

```sh
# first time, or after changing rrweb-snapshot source: build the dist then the image
cd packages/rrweb-snapshot && yarn build && cd ../..
docker build -t rrweb-webkit-test -f Dockerfile.webkit-test .

# run rrweb-snapshot webkit tests
docker run --rm -e BROWSER=webkit rrweb-webkit-test \
  yarn workspace rrweb-snapshot vitest run --config vitest.config.webkit.ts

# run rrweb webkit tests
docker run --rm -e BROWSER=webkit rrweb-webkit-test \
  yarn workspace rrweb vitest run --config vitest.config.webkit.ts

# iterate on test file and/or dist without rebuilding the image
# (run `yarn build` in the relevant package first if you changed source)
docker run --rm -e BROWSER=webkit \
  --mount type=bind,src=/absolute/path/to/rrweb/packages/rrweb-snapshot/dist/rrweb-snapshot.umd.cjs,dst=/work/packages/rrweb-snapshot/dist/rrweb-snapshot.umd.cjs \
  --mount type=bind,src=/absolute/path/to/rrweb/packages/rrweb-snapshot/test/monkey-patched.test.ts,dst=/work/packages/rrweb-snapshot/test/monkey-patched.test.ts \
  rrweb-webkit-test bash -c 'yarn workspace rrweb-snapshot vitest run --config vitest.config.webkit.ts'
```

The image is based on `mcr.microsoft.com/playwright:v1.61.1-jammy` which has all required system libraries pre-installed. The same image can be used to run webkit tests from any package in the monorepo by changing the `yarn workspace` command. Rebuild the image after updating the `playwright` package version or adding new test files.

- Lint: `yarn lint`
- Rewrite files with prettier: `yarn format` or `yarn format:head`

## Coding style

The pre-commit hook automatically formats staged TypeScript (`.ts`) and
Markdown (`.md`) files. Only the staged changes are formatted, so partially
staged files are safe to commit.

If you installed with `--ignore-scripts`, run `yarn run postinstall` to set up
the hook. It requires Python 3.8 or newer and supports macOS, Linux, and WSL.
Existing custom hooks are left in place. To add formatting to one, copy the
`git-format-staged` command from `scripts/install-git-hooks.cjs`.

See [documentation](docs/development/coding-style.md)

## License

rrweb is [MIT licensed](LICENSE).

By contributing to rrweb, you agree that your contributions will be licensed
under its MIT license.
