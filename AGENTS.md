# axo

- axios is the specification. When unsure what axo should do, add a case to `conformance/cases.mjs` and see what axios does.
- Never mark a case `known` to get a green run. It is for limits of Blood's transport, with the reason, and the README lists them.
- Names follow axios in snake case: `maxRedirects` is `max_redirects`. The codes in `Code.text` are the ones axios and Node use.
- `src/send.blood` sends and reads, `src/transform.blood` turns data into bytes and back, `src/form.blood` names nested values, `src/url.blood` builds addresses. `conformance` is a program and stays out of the library.
- An unset `Config` field is `.None`, so that the instance's value applies. Never give a field a default value; apply it where it is used.
- After edits: `scripts/verify`.
- `blood guide` explains the language, `blood guide list` its topics.
