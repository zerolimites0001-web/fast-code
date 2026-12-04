# 🔒 Security policy

## Scope

fast-code is a local coding agent. It can read and write files and execute shell commands with your user privileges. Treat it like any other tool that runs code on your machine.

## Supported versions

| Version | Supported |
|---|---|
| `main` (0.3.x) | ✅ |
| older versions | ❌ |

## Reporting a vulnerability

**Please do not open a public issue for security problems.**

- Use GitHub's [Private Vulnerability Reporting](https://github.com/zerolimites0001-web/fast-code/security/advisories/new), or
- Contact the maintainer privately with:
  - a description of the issue;
  - reproduction steps (a PoC if possible);
  - the affected version or commit;
  - the estimated impact.

You can expect an acknowledgement within **72 hours** and a fix plan shortly after.

## Safe usage

- Review tool calls before approving them. `bash` runs real commands.
- Use `--yolo` only inside containers, VMs, or throwaway environments.
- API keys live in `~/.fast-code/config.json` or environment variables — keep that file private and never commit it.
- MCP servers run with your permissions; only add servers you trust.
- Keep Node.js and your MCP dependencies up to date.

Thanks for helping keep fast-code safe ⚡
