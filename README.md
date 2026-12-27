# axo

The [axios](https://github.com/axios/axios) API for [Blood](https://github.com/anomalyco/blood): instances, interceptors, JSON, forms, redirects, timeouts and the same error codes.

```blood
namespace demo

@derive(std.Json)
struct Repo { full_name: str, stargazers_count: u64 }

pub fn main() fails { axo.Error, std.sys.IoError } {
    provide { axo.Host, http.Client.Reactor(axo.live()) } {
        let api = axo.create(base_url: .Some("https://api.github.com"), timeout: .Some(5000))
        let repo = api.get("/repos/anomalyco/blood")?.json<Repo>()?
        std.sys.Stdio.write_out("${repo.full_name}: ${repo.stargazers_count} stars\n")?
    }
}
```

> [!WARNING]
> Experimental. Blood is pre-alpha and its TLS is unaudited, so do not send real secrets with axo.

## How close to axios

**264 of 273 cases** give the same result as axios 1.23.0 in Node: the same request on the wire, and the same response or error for the caller. CI sends every case with both. The other 9 differ because of Blood's HTTP transport:

- A header you turn off is not sent, except `User-Agent` and `Accept`: the transport then sends `blood` and `*/*`.
- Brackets, braces, `|`, `^` and backticks in an address are sent escaped. axios sends most of them as they are.
- A text or bytes body without a `Content-Type` is sent as `application/octet-stream`. This does not concern `post`, `put` and `patch`, which have a default type.
- `QUERY` without data has no `Content-Length: 0`.
- `status_text` is the standard phrase for the status, not the one the server sent.
- A 205 response with a body is an error.
- When the connection breaks in the middle of a body, `error.response` has no headers.

`User-Agent` names axo instead of axios, and connection headers and multipart boundaries are not compared.

## Install

You need Linux and Blood 0.0.24. Add axo and `http` to your `package.blood`, with what they and their own dependencies may use:

```blood
Package {
    name: "demo"
    entry: "demo.main"
    src: "src"
    toolchain: "0.0.24"
    deps: [
        Dep {
            name: "axo"
            source: .Git { url: "https://github.com/MasRama/axo.git", branch: "main" }
            caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler]
        }
        Dep { name: "http", source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
    ]
    grants: [
        Grant { via: ["http", "schedule"], caps: [.Clock] }
        Grant { via: ["http", "tls"], caps: [.Fs] }
        Grant { via: ["http", "tls.io"], caps: [.Fs, .Net] }
    ]
}
```

Then run `blood pkg lock`. The example above is a whole program: put it in `src/main.blood` and start it with `blood run demo.main`.

## Use

```blood
let api = axo.create(
    base_url: .Some("https://api.example.com"),
    timeout: .Some(5000),
    headers: axo.headers([("X-Client", "shop")]),
)

let found = api.get("/items", params: .Some(axo.params([("q", "tea"), ("page", "2")])))?
let made = api.post("/items", axo.body(Item { name: "Tea", tags: ["hot"] }))?

let form = axo.FormData.new()
form.append("title", "Receipt")
form.append_file("file", "receipt.txt", "text/plain", std.bytes.of_str("Total: 5"))
let sent = api.post("/files", .Form(form))?
```

`axo.get`, `axo.post` and the others work without an instance. Options have axios's names in snake case, so `maxRedirects` is `max_redirects`. [`Config`](src/config.blood) lists them all.

A response has `data`, `status`, `status_text`, `headers`, `config` and `url`. `json<T>()` reads the body into a type and `text()` gives it as text.

### Errors

A status outside 200 to 299, a timeout and a failed connection are all an `axo.Error`. `code.text()` is the code axios uses, and `response` is there if the server answered.

```blood
match try api.get("/items/9") {
    .Ok(r) => std.sys.Stdio.write_out(r.text())?,
    .Err(e) => if e.status() == .Some(404) { std.sys.Stdio.write_out("No such item\n")? } else { fail e.clone() },
}
```

To cancel a request, cancel the task it runs in. The error is then `ERR_CANCELED`, and `is_cancel()` is true.

### Interceptors

```blood
priv fn token(move c: axo.Config) -> Result<axo.Config, axo.Error> {
    c.headers.set("Authorization", "Bearer secret")
    .Ok(c)
}

let id = api.request_interceptors.use(token)
api.request_interceptors.eject(id)
```

`add` takes an `axo.Interceptor` with `fulfilled`, `rejected` and `run_when`. Request interceptors run last added first, as in axios.

### Tests

Give your code `http.Client.Stub` instead of `http.Client.Reactor` and it runs without a network.

## Not included

- Proxies, HTTP/2, Unix sockets and TLS below 1.3: Blood's client has no support for them.
- `responseType: "stream"`, progress events and `maxRate`: axo reads a whole body at once.
- `beforeRedirect`, custom adapters, defaults per method (`headers.post`) and `synchronous` interceptors.
- What only a browser does, such as XSRF cookies.

`timeout` counts connecting and waiting for the headers separately, so a request can take up to twice as long before it fails.

## License

[MIT](./LICENSE). axo is not affiliated with axios.
