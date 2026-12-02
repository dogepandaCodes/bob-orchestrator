<!-- title: Route Scanner Tools -->
<!-- keywords: list_endpoints, search_endpoints, diff_route, get_endpoint_contract, scanner -->
<!-- summary: The four route tools, how the source scanner finds HTTP routes, and its limits. -->
# Route Scanner Tools

Four tools answer from a source scanner that reads the current repo on every call, with no cache.
They work without Bob. Their trace `source` is `scanner`, except a Bob-backed contract.

## Tools

| Tool | Arguments | Returns |
|---|---|---|
| `list_endpoints` | none | Every route, sorted, with methods, defining files and calling files |
| `search_endpoints` | `keyword` (required) | Routes whose path, a defining file or a calling file contains the keyword, case-insensitive |
| `diff_route` | `old`, `next` (both required) | Both routes' methods and callers, and the files that call only the old route |
| `get_endpoint_contract` | `route` (required) | The route's facts; with Bob installed, also an explorer's reading of the contract |

`diff_route` and `get_endpoint_contract` look a route up exactly first, then take the first route
whose path ends with or contains the given text, case-insensitive.

## get_endpoint_contract with Bob

The server delegates a fixed task to an explorer: the route's method, path and query parameters,
request and response bodies, auth and errors, starting from up to eight defining and calling
files. If Bob fails, the scanner's facts come back with the reason Bob could not add the
contract.

## What the scanner reads

- TypeScript and JavaScript files (`.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`), and Python,
  Ruby, Go, Java, PHP and Rust files (`.py`, `.rb`, `.go`, the Java extension, `.php`, `.rs`),
  under the repo root.
- At most 4000 files, 12 folder levels deep; a file over 400,000 bytes is treated as empty.
- It skips `node_modules`, `.git`, `dist`, `build`, `.next`, `.cache`, `.vite`, `coverage`,
  `.figma`, every other folder whose name starts with a dot, and the protected paths listed in
  [security filter, files never read](../mcp-server/security-filter.md).

## How a route is recognized

| Kind | Pattern in source |
|---|---|
| Caller | A string literal as the first argument of `fetch(`, `axios(` or `axios.<method>(`, `request(`, or `httpClient.<method>(` |
| Definition | `app`, `router`, `server` or `api` followed by `.get`, `.post`, `.put`, `.patch`, `.delete` or `.all` with a string literal first argument |

Before matching, a URL is normalized: a leading `${...}` is dropped (so `${BASE}/messages` becomes
`/messages`), an inner one becomes `{}`, and the query and fragment are cut. A caller counts only
if the result is a path starting with `/` or a full `http` or `https` URL.

## Known limits

- The patterns are heuristic: routes defined through decorators, config files, other frameworks,
  or URLs built outside a string literal are not found.
- A route with no server-side definition shows no methods.

## See Also

- [delegate, explorers](delegate.md) -- the Bob side of a contract
- [playbook, team lead](playbook.md) -- when the model should use these first
- [security filter, files never read](../mcp-server/security-filter.md) -- skipped paths
