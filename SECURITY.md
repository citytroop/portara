# Security policy

## Supported versions

Portara has not had a release yet. Only the latest commit on `main` is
supported. Fixes land there.

## Reporting a vulnerability

Please report privately. **Do not open a public issue.**

Use GitHub's private vulnerability reporting: open the repository's
[Security tab](https://github.com/citytroop/portara/security) and choose
**Report a vulnerability**
([direct link](https://github.com/citytroop/portara/security/advisories/new)).
Only the maintainer sees the report.

Please include:

- what the problem is and what an attacker could do with it;
- the steps to reproduce it: the command, and a minimal pipeline file with
  secrets removed;
- the commit you tested, your Node version and your operating system;
- a fix or a workaround, if you have one.

Do not include real credentials or real personal data. Made-up values are
enough.

## What to expect

Portara is maintained by one person. Your report is acknowledged as soon as
the maintainer can read it. You are then told whether the problem is
confirmed, and what the plan is. Once a fix is on `main`, the advisory is
published and you are credited, unless you ask not to be.

Please give the maintainer a fair chance to fix the problem before you make it
public.

## What Portara handles that is sensitive

- **Credentials.** A pipeline file does not hold a secret. It names an
  environment variable, as in `connection: ${env.PG_URL}`, and the tool reads
  the value from the environment when it runs. The tool does not read a `.env`
  file by itself.
- **Consent sessions.** A source with a sign-in or consent step stores its
  session under the work folder, in `.portara/auth/<sourceId>.json`, with file
  mode `0600` (readable only by the user who ran the command). The session
  data is never printed, with or without `--json`.
- **The work folder.** `.portara/` can also hold cached responses, rejected
  rows and extracted data. Treat it like the data itself, and keep it out of
  version control.
- **The AI step.** The `llm-classify` step sends rows to a model API. It sends
  only the fields listed in the step's `send` option, and only for the rows
  that still have no category. Nothing else leaves your machine.

A way around any of these is a vulnerability. Please report it.
