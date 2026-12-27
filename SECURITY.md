# Security

axo is experimental. Blood is pre-alpha and its TLS has not been audited. Do not send real secrets with it.

## Report a vulnerability

Use **Report a vulnerability** under the repository's Security tab, not a public issue. Include the version, the steps and what an attacker gains. Expect an answer within 7 days.

## What axo does

- `Authorization` and `Cookie` are dropped when a redirect leaves the origin, and `Proxy-Authorization` on every redirect. `sensitive_headers` names more headers to drop when the origin changes.
- Control characters are removed from header values, so a value cannot add a header.
- A multipart boundary is one that appears in no field, or a random one when files are read from disk.
- Certificates and host names are always checked.
- Printing an `axo.Error` shows its code and message, never headers or bodies.

## What is up to you

- `http://` and private addresses are allowed, as in axios. If users choose the address, check it first, and again in `before_redirect`. A `lookup` function decides which addresses a host may have.
- `Error.to_json` holds the config and its credentials. Name what must not reach a log in `redact`.
- There is no limit on the size of a response, as in axios. Set `max_content_length` for servers you do not trust.
