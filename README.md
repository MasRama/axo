# axo

The [axios](https://github.com/axios/axios) API for [Blood](https://github.com/anomalyco/blood): instances, interceptors, JSON, forms, redirects, timeouts and the same error codes.

```blood
namespace demo

@derive(std.Json)
struct Repo { full_name: str, stargazers_count: u64 }

pub fn main() fails { axo.Error, std.sys.IoError } {
    provide { axo.Live } {
        let api = axo.create(base_url: .Some("https://api.github.com"), timeout: .Some(5000))
        let repo = api.get("/repos/anomalyco/blood")?.json<Repo>()?
        std.sys.Stdio.write_out("${repo.full_name}: ${repo.stargazers_count} stars\n")?
    }
}
```

> [!WARNING]
> Experimental. Blood is pre-alpha and its TLS is unaudited, so do not send real secrets with axo.

## Speed

<img src=".github/benchmark.png" width="640" alt="Where axo 0.1.0 beats axios 1.23.0 on a local server: start and one request 42 times faster, memory for one request 18 times less, GET 8 at a time 15 times faster, GET one at a time 4.9 times, POST JSON 4.4 times, 100 MB download as text 2.6 times and as bytes 1.8 times.">

## How close to axios

**477 of 483 cases** give the same result as axios 1.23.0 in Node: the same request on the wire, and the same response or error for the caller. CI sends every case with both. The other 6 are different on purpose:

- axios sends a password from `http_proxy` without decoding it, so `p%40` stays `p%40`. axo sends `p@`.
- Over HTTP/2, axios leaves out `auth`, fails on `get` and `delete` with a body, and waits forever when the server closes the connection. axo sends both and reports `ECONNRESET`.
- Over HTTP/2, axios sends a `Host` header of your own next to an `:authority` that says something else, which the standard forbids. axo puts it in `:authority`.

`User-Agent` names axo instead of axios, and multipart boundaries are not compared.

## Install

You need Linux and Blood 0.0.25. Add axo to your `package.blood`, with what it and its own dependencies may use:

```blood
Package {
    name: "demo"
    entry: "demo.main"
    src: "src"
    toolchain: "0.0.25"
    deps: [
        Dep {
            name: "axo"
            source: .Git { url: "https://github.com/MasRama/axo.git", branch: "main" }
            caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler]
        }
    ]
    grants: [
        Grant { via: ["axo", "http"], caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Grant { via: ["axo", "http", "schedule"], caps: [.Clock] }
        Grant { via: ["axo", "tls"], caps: [.Fs] }
        Grant { via: ["axo", "tls.io"], caps: [.Fs, .Net] }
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
form.append_path("file", "receipt.pdf", "application/pdf", "/tmp/receipt.pdf")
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

`e.to_json()` is the error with its config, for a log. Name the keys to hide in `redact`.

### Streams

With `response_type: .Some(.Stream)` the response is there as soon as its headers are:

```blood
let big = api.get("/export", response_type: .Some(.Stream))?
if big.stream() is .Some(body) {
    while body.next()? is .Some(piece) { std.sys.Stdio.write_out("${piece.len()} bytes\n")? }
}
```

A stream can be the body of another request. `.File(path)` sends a file from disk, and `.Source(name)` sends what your own `axo.Source` layer hands out.

### Several requests at once

Make the instance inside each task. The tasks still share their connections.

```blood
priv fn client() -> axo.Instance { axo.create(base_url: .Some("https://api.github.com")) }
priv fn page(path: str) -> str needs { axo.Adapter } fails { axo.Error } { client().get(path)?.text() }

priv fn two() -> (str, str) needs { axo.Adapter, std.tasks.Tasks } {
    scope {
        let a = fork { page("/zen") ?? "" }
        let b = fork { page("/octocat") ?? "" }
        (std.tasks.Task.join_ok(move a), std.tasks.Task.join_ok(move b))
    }
}
```

`axo.abort_controller()` works like `AbortController`: pass its `signal` in the config and call `abort()` from another task.

### Interceptors

```blood
priv fn token(move c: axo.Config) -> Result<axo.Config, axo.Error> {
    c.headers.set("Authorization", "Bearer secret")
    .Ok(c)
}

let id = api.request_interceptors.use(token)
api.request_interceptors.eject(id)
```

`add` takes an `axo.Interceptor` with `fulfilled`, `rejected`, `run_when` and `synchronous`. Request interceptors run last added first, as in axios.

### Adapters

`axo.Adapter` is the `adapter` of axios. An interceptor cannot send requests itself, but an adapter can:

```blood
/// Sends a request again when the server is busy.
layer Retry: axo.Adapter needs { axo.Adapter, std.sys.Clock } {
    fn send(config: axo.Config) -> axo.Response fails { axo.Error } {
        let answer = axo.Adapter.send(config)?
        if answer.status != axo.status.SERVICE_UNAVAILABLE { return answer }
        std.sys.Clock.sleep(std.time.millis(500))
        axo.Adapter.send(config)?
    }
    fn read(stream: axo.Stream) -> Option<Vec<u8>> fails { axo.Error } { axo.Adapter.read(stream)? }
    fn close(stream: axo.Stream) { axo.Adapter.close(stream) }
}
```

Start the program with `provide { axo.Live, Retry }`. In tests, provide only an adapter that answers by itself, and nothing touches the network.

### Named differently

| axios | axo |
| --- | --- |
| `onUploadProgress`, `onDownloadProgress` | a layer for `axo.Events`: `provide { axo.Host, Bar, axo.NoSource, axo.NoUnixSockets, axo.Http }` |
| `httpsAgent: { ca, servername }` | `ca`, `server_name` |
| `headers: { post: { .. } }` | `method_headers` |
| `method: 'PROPFIND'` | `method_name` |
| `http2Options: { sessionTimeout }` | `http2_options` |
| `validateStatus: null` | `validate_status: .Some(axo.any_status)` |
| `socketPath` | `socket_path`, with a layer for [`axo.UnixSockets`](src/system.blood) |
| `axios.toFormData`, `axios.formToJSON`, `axios.mergeConfig` | `axo.to_form_data`, `axo.form_to_json`, `Config.merge` |
| `HttpStatusCode.NotFound` | `axo.status.NOT_FOUND` |
| `headers.getContentType()` | `headers.get("Content-Type")` |
| `axios.all`, `axios.spread`, `CancelToken` | `scope` and `fork`, `axo.abort_controller()` |

## Not included

- TLS 1.2, client certificates and `rejectUnauthorized: false`: Blood's TLS has none of them.
- Several HTTP/2 requests on one connection at the same time. Requests made together open a connection each.
- `httpAgent` and `transport` as objects. An `axo.Adapter` layer takes their place.
- What only a browser does: `withCredentials`, XSRF cookies and the `xhr` and `fetch` adapters.

## License

[MIT](./LICENSE). axo is not affiliated with axios.
