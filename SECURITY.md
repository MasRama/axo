# Security

axo is experimental. Blood is pre-alpha and its TLS has not been audited. Do not send real secrets with it.

## Report a vulnerability

Use **Report a vulnerability** under the repository's Security tab, not a public issue. Include the version, the steps and what an attacker gains. Expect an answer within 7 days.

## What axo does

- `Authorization`, `Proxy-Authorization` and `Cookie` are dropped when a redirect goes to another host that is not a subdomain, or from HTTPS to HTTP. `sensitive_headers` names more headers to drop when the origin changes.
- Control characters are removed from header values, so a value cannot add a header.
- A multipart boundary is one that appears in no field.
- Printing an `axo.Error` shows its code and message, never headers or bodies.

## What is up to you

- `axo.live()` allows `http://` and private addresses, as axios does. If users choose the address, start from `http.ClientReactorConfig {}` instead, which refuses both.
- There is no limit on the size of a response, as in axios. Set `max_content_length` for servers you do not trust.
