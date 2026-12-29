# Contributing

Thank you for your interest in contributing to @revenium/cli!

## Getting Started

1. Fork the repository and create a feature branch
2. Install dependencies: `npm install`
3. Make your changes following existing code patterns
4. Run tests: `npm test` (the release workflow tests also need `jq` and `sha256sum` on the PATH)
5. Build: `npm run build`
6. Submit a pull request with a clear description

## What to Contribute

- Bug fixes and improvements
- New CLI commands
- Documentation updates
- Test coverage improvements
- Shell profile detection improvements

## Development Setup

```bash
git clone https://github.com/YOUR-USERNAME/revenium-cli-node.git
cd revenium-cli-node

npm install

npm test

npm run build
```

## Code Guidelines

- Follow the existing TypeScript code style
- Use async/await for asynchronous operations
- Keep CLI output user-friendly with chalk colors
- Use ora spinners for long-running operations

## Pull Request Guidelines

- Keep changes focused and atomic
- Include tests for new functionality
- Update documentation if needed
- Ensure all tests pass before submitting
- Write clear commit messages

## Releasing (maintainers)

- A release is published by pushing the tag `v<version>` on a commit of `main` in `revenium/revenium-cli-node`. The tag must match `version` in `package.json`, and prerelease versions are not published.
- The Publish workflow lints, tests and builds the package, scans it for malware, publishes that exact scanned file to npm with trusted publishing, and attaches the scan report to the GitHub release.
- Do not run `npm publish` from a laptop.
- To rehearse the scan, open Actions, select "Publish", click "Run workflow" and tick `inject_eicar`. The malware scan must fail and the publish job does not run.
- Settings outside this repository that the workflow depends on, all required before the first tag:
  - The npm trusted publisher for `@revenium/cli`: repository `revenium/revenium-cli-node`, workflow `publish.yml`, environment `npm`, allowed actions set to `npm publish`. A trusted publisher with no successful publish within 2 days of its creation expires and must be created again.
  - The `npm` environment in `revenium/revenium-cli-node`, with a deployment policy that only allows tags matching `v*` and a required reviewer. npm checks only the repository, the workflow file name and the environment, so this policy is what keeps an edited copy of the workflow on another branch from publishing.
  - A tag ruleset for `v*` in `revenium/revenium-cli-node` that restricts creating, moving and deleting those tags to the people who release.
  - Publishing access for `@revenium/cli` on npm set to "Require two-factor authentication and disallow tokens", existing tokens with publish rights revoked, and the package owners limited to the people who release. An owner with two-factor authentication can still publish by hand, so the scan covers every release only while owners follow the rule above.

## Questions?

- Check existing issues first
- For bugs: Create an issue with reproduction steps
- For questions: Email support@revenium.io

## Security

For security vulnerabilities, please follow our [Security Policy](SECURITY.md) - do not create public issues.

## License

By contributing, you agree your contributions will be licensed under the MIT License.
