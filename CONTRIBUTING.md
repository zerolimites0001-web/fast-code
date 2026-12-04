# 🤝 Contributing to fast-code

Thanks for stopping by! fast-code is a small, deliberately dependency-free project — issues, ideas, and pull requests are all welcome.

## Before opening an issue

1. Search [existing issues](https://github.com/zerolimites0001-web/fast-code/issues) to avoid duplicates.
2. Make sure you are on the latest `main`.
3. Reproduce with the smallest possible prompt / config.

Use the **New issue** templates — they collect the details needed to help fast.

## Pull requests

```bash
git clone https://github.com/zerolimites0001-web/fast-code.git
cd fast-code
git checkout -b feat/my-improvement
```

1. Keep the scope focused on one change.
2. Match the existing style: ESM, 2-space indentation, no runtime dependencies.
3. Run `npm run check` before pushing.
4. Explain **what** changed and **why** in the PR description.

### Commit convention

We follow [Conventional Commits](https://www.conventionalcommits.org/):

```
feat: add transcript search
fix: preserve reasoning blocks when resuming
perf: lazy-load provider modules
docs: document custom providers
refactor: split TUI input handling
chore: update CI matrix
```

## Ground rules

- **No runtime dependencies.** The zero-dependency promise is a feature; if a change needs a package, discuss it in an issue first.
- Do not commit API keys, `~/.fast-code` dumps, or session history.
- Keep the TUI responsive: avoid blocking work on the main thread.
- Add a short note to the README when you add user-facing flags, keybinds, or commands.

## License

By contributing, you agree that your contribution is released under the [MIT License](LICENSE).

---

Questions? Open an issue with the **question** label — happy to help ⚡
