# Contributing to MailBridge

Thanks for considering a contribution! MailBridge is a small, dependency-free
Google Apps Script project, so the bar for contributing is intentionally low.

## Ground rules

- **No build step.** The project runs directly as Apps Script (`.gs`) and
  `HtmlService` (`.html`) files. Please don't introduce a bundler, transpiler,
  or framework (see `docs/ARCHITECTURE.md` and `docs/SPEC.md` for the design
  rationale).
- **No new paid/external services.** MailBridge is designed to run for free
  on Gmail + Google Apps Script + Slack. PRs that add a dependency on an
  external database, paid API, or hosted backend will likely be declined.
- **Stay organization-agnostic.** Core code (`src/`, `web/`) must not contain
  code, labels, or sample data specific to any organization or use case.
  Organization-specific setups belong only in `examples/*.json`.
- **Never commit secrets.** Slack Bot Tokens, script IDs tied to a personal
  account, or any `.clasp.json` must never be committed. See `.gitignore`.
- **Keep the module boundaries.** Each `src/*.gs` file is an object namespace
  (e.g. `GmailService`, `SlackService`, `TemplateService`). Only functions
  meant to be called from the Web UI (`google.script.run`) belong as
  top-level functions in `src/Code.gs`. Private helpers end with a trailing
  underscore (`doThing_`) so Apps Script won't expose them to the client.

## Repository layout

```
src/        Apps Script backend (.gs)
web/        HtmlService frontend (.html)
examples/   Example rule sets (see "Examples" in README.md)
docs/       SPEC.md (spec) and ARCHITECTURE.md (implementation contract)
tests/      node --test unit tests
```

## Development workflow

1. Fork and clone the repository.
2. Follow the **Google Apps Script Setup** section in `README.md` to create
   your own test Apps Script project and connect it with `clasp`.
3. Make your change. For backend changes, edit `src/*.gs`; for UI changes,
   edit `web/*.html`.
4. Run `npm test` if you're touching logic covered by `tests/`.
5. `npm run push` to push to your personal test deployment and verify the
   change in the Web App before opening a PR.

## Pull requests

- Keep PRs focused on a single change.
- Describe what you tested manually (Apps Script has no good way to run a
  full integration test outside of a real account) — screenshots or a short
  description of the manual test are welcome.
- If your change affects the Config/Rule/Template data shapes described in
  `docs/ARCHITECTURE.md`, please call that out explicitly in the PR
  description, since those are treated as an interface contract between the
  backend and frontend.

## Reporting issues

Please include:
- What you expected to happen vs. what happened.
- Relevant entries from the **Logs** screen (remember: logs never contain
  email bodies or tokens, so they're safe to paste).
- Whether you're running on a personal `@gmail.com` account or a Google
  Workspace account (this affects the Web App access setting — see
  README's "Deploy Web App" section).

## License

By contributing, you agree that your contributions will be licensed under
the project's MIT License (see `LICENSE`).
