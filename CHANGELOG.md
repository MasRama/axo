# Changelog

## 0.1.0 (2026-12-28)


### ⚠ BREAKING CHANGES

* axo.live() is replaced by the axo.Live bundle, and requests need axo.Adapter instead of http.Client.

### Features

* cover everything axios does in Node ([#3](https://github.com/MasRama/axo/issues/3)) ([58912c3](https://github.com/MasRama/axo/commit/58912c3e99f356bb9fe873a32c29af026461089f))
* send HTTP requests with the axios API ([634e8e1](https://github.com/MasRama/axo/commit/634e8e1ac6ea459b146dabe6b6d8f4a8a32f7241))


### Performance Improvements

* move large bodies instead of copying them ([#4](https://github.com/MasRama/axo/issues/4)) ([c4beea3](https://github.com/MasRama/axo/commit/c4beea391aa17cc1f02f4c9a52b0cfb0c8525dcb))
