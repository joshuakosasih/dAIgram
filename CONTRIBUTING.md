# Contributing

Issues and pull requests are welcome. For anything larger than a fix, open an issue first so we can agree on the shape.

- Run `npm run type-check` and the checks that touch your change (`npm run test:*`) before opening a pull request.
- The browser tests need `npx playwright install chromium` once, then `npm run test:canvas`.
- After editing `skills/daigram-skill`, run `npm run sync:skills`.
- Keep changes small and focused; explain the why in the pull request, not in code comments.

## License of contributions

By contributing you confirm that you wrote the change or have the right to submit it, that it is licensed under the
AGPL-3.0-only like the rest of the project, and that you also grant the maintainer the right to license it under other
terms (for example in a hosted or commercial edition). This is more than the usual sign-off: it is a license grant to the
maintainer. Say that you agree with a `Signed-off-by:` line on your commits (`git commit -s`).
