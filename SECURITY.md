# Security Policy

There is no server and no telemetry.

## Supported versions

Supported versions: latest `main` only.

| Version                         | Supported |
| ------------------------------- | --------- |
| Latest `main`                   | Yes       |
| Tagged releases (e.g. `v1.0.0`) | No        |

Tagged releases are snapshots; security fixes are made on `main` and are not
backported to earlier tags.

## Reporting a vulnerability

Report vulnerabilities privately via GitHub Security Advisories: on the
repository's [Security tab](https://github.com/DenimPatel/eisenmatrix-calendar/security),
choose **Report a vulnerability**. Do not open a public issue for a security
problem.

## Scope

### In scope

- XSS via imported item titles or notes (for example, via imported JSON or CSV).
- Prototype pollution via imported JSON.
- Service-worker cache poisoning.
- Notification spoofing (spoofed or misleading notifications).

### Out of scope

- Anything requiring physical access to an unlocked device.
- Browser zero-days.
- Unencrypted-at-rest IndexedDB data, which is by design and documented in the
  [README Data & privacy section](./README.md#data--privacy).
