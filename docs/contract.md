# Application contract, revision 1 (SDK document, not a wire version)

This is a language-independent description of the existing production protocol.
Python and Rust implementations may own the entire application including its UI.
They do not need TypeScript. A browser view needs an equivalent theme listener
and URL resolver, potentially installed by a future framework adapter.
Runtime and language are separate concerns; theme is per view, never per server.

## Authority and configuration

Gateway writes PIONEER_BOOTSTRAP (absolute file path, JSON, maximum 16384 bytes).
Required execution_id is 21 URL-safe identifier characters; ui_proxy.credential
is 64 lowercase hex characters. host_api is null or endpoint, credential,
capabilities. ui_base_path is currently `/` and is not the browser grant root.
APP_DATA is an absolute backend data directory. No PORT/HOST requirement is
introduced by the SDK. Explicit configuration has identical validation.

UI proxy HTTP and WebSocket upgrades carry pioneer-app-execution-credential and
pioneer-app-user-id. Check the credential independently, constant-time, before
trusting identity (21 ASCII alphanumeric characters). Readiness checks only the
credential. Missing bootstrap never grants development authority. Duplicate
security headers are rejected by the Node adapter; custom adapters must reject
or return missing for duplicates, rather than merge them.
Identity is an admitted principal, not OS impersonation or PTY ownership.
Backends must enforce their own per-user resource access. PTYs run as Gateway's
OS account; do not expose a terminal handle to an unauthorized caller.

Gateway also provides pioneer-app-base-path, a relative reference from the
requested document to the grant root. An authenticated backend may render it as
an HTML base href (escaped). The browser SDK uses an explicit baseUrl or a base
href element, not token/path heuristics. Opaque iframe origin precludes ambient
cookies/storage authority. URLs retain proxy prefixes and must stay in that
view. Browser requests normally use credentials: 'omit'; they carry the scoped
view URL, never execution credentials.

## Theme

The iframe parent, or the direct dev page's own window, posts
`{type:'pioneer.theme', theme: snapshot}`. SDK 0.2 uses the complete serialized native
Theme, rather than 0.1's selected flat `palette`. Native names and nesting remain
intact: `mode`, resolved `colors`, `light_theme`, `dark_theme`, `tokens`, fonts,
radii, shadow/focus/scrollbar settings, list/sheet settings and syntax highlighting.
`semantic_tokens` also carries the full native semantic projection. Both theme
configs retain all theme-file keys, including nullable inherited colors and
highlight settings. Resolved colors are CSS strings; raw config values may use
native color names or gradients. Unknown fields and nested JSON values survive.

The source is checked before decoding: embedded pages accept only their parent;
top-level pages require self plus exact origin. The SDK validates the snapshot's
required shape, resolved CSS colors and finite numeric settings, then clones and
deep-freezes the entire tree without a projection whitelist. JSON is bounded to
50,000 values, 32 nesting levels, 1 MiB of key/string characters and 64 KiB per
string. Invalid, oversized or cyclic snapshots do not replace the last valid one.
Theme remains public styling data, never an identity proof or backend authority.

Connect during module initialization before iframe load (production) or
DOMContentLoaded (dev). The listener installs synchronously; `current` starts null
and late subscribers receive the known immutable snapshot immediately. Clients
are independent; disposal removes their listeners. There is no handshake/resend,
DOM mutation or synthesized host palette. Full snapshots update on native theme
changes, including edits only to the inactive Light/Dark config. Native delivery
caches snapshots on theme notifications rather than serializing them each poll.

SDK 0.2 intentionally does not interpret old `palette` messages. Update Desktop
and the SDK together. See [the complete format and migration](theme.md).

## View presentation

Desktop exposes a per-WebView presentation bridge, independent of backend Host
API authority. `view.setPlacement` sends a window message
`{type:'pioneer.view.setPlacement', id, placement}` to the parent (installed
iframe) or the same window with its exact origin (direct dev page). Placement
is exactly `fullscreen`, `bottom` or `right`. Fullscreen fills Pioneer's app area,
using its existing expanded placement, not OS fullscreen. Apps page opening
defaults to fullscreen. Changing placement retains the page and its state.

`view.close()` sends `{type:'pioneer.view.close', id}` through the same window
transport. It closes only the current presentation through the existing Desktop
view-close lifecycle, without uninstalling, deleting data, quitting Desktop
or explicitly stopping the backend. It returns void and has no acknowledgement,
because closing destroys the caller's JavaScript context. State should be saved
before requesting close. An unsupported host may ignore it; synchronous
transport errors throw `sdk.view_unavailable`, and disposal throws `sdk.closed`.

Desktop accepts messages only from its own App iframe or the direct dev page's
same-origin window. A private per-WebView 128-bit token authenticates the narrow
native IPC hop; it is not a backend credential and is not passed to the installed
App iframe. The native queue has 32 slots, is drained by the view command task
and is dropped with the WebView on revocation.

`view.openFloatingThread(options?)` sends
`{type:'pioneer.view.openFloatingThread', id, options}` through that bridge.
Options can contain an optional `threadId` and an optional `context` with
`label` and `data`. The host supplies the source app and checks workspace access.
It replies after opening the requested thread or picker with
`{type:'pioneer.view.result', id, command:'openFloatingThread', ok:true}`,
or with `ok:false` and a machine-readable `error`. The open request has no
authority to send on the user's behalf or grant agent tool access. Context sent
by the user follows the thread's history visibility.

Desktop acknowledges a placement request with
`{type:'pioneer.view.result', id, placement}` through the parent/self message
source. The SDK checks that source and (for dev) origin, then matches both ID
and placement. IDs contain 128 random bits from getRandomValues, including in
opaque sandbox origins. Calls time out after five seconds, never implicitly
retry, and have a limit of 16 pending per connection. A timeout leaves the
outcome unconfirmed; Desktop may already have applied the request.
Disposal clears timers and rejects pending calls. Older Desktop versions and
ordinary browsers have no presentation bridge; their calls time out. This
addition does not change Gateway JSON-RPC or grant the page execution credentials.

## Host transport

Backend-only WebSocket at bootstrap host_api.endpoint. Authorization: Bearer
execution credential; no Origin. Capability host.pty is required. JSON-RPC 2.0,
request identifiers of exactly 21 Unicode characters (Gateway RequestId).
SDK generates 21 ASCII base64url characters with 126 random bits and excludes
collisions with pending requests. Create keys and stream IDs retain their own
independent limits; they are not RequestId. Errors use numeric -32001 and a stable host.* string
in error.message. Preserve host string codes independently of SDK codes.
No protocol version or capability subversion is currently supplied.
Execution revocation closes connections; handshake 401/403 is terminal, other
transport loss alone cannot conclusively distinguish revocation from an outage.
SDK retries are bounded, never an endless recovery loop.

PTY methods (wire spelling):

| Method | Parameters | Important result |
| --- | --- | --- |
| host.pty.create | key, dimensions, optional command:string[], cwd:string | session_id, input_sequence, retention_seconds:300 |
| host.pty.input | session_id, sequence, bytes:u8[] | accepted_sequence |
| host.pty.resize | session_id, dimensions | operation completion |
| host.pty.keepalive | session_id | alive:true (Pty.keepalive plus automatic heartbeat) |
| host.pty.close | session_id | closed:true |
| host.pty.subscribe | session_id, stream_id, after | subscribed, window:65536 |
| host.pty.ack | session_id, stream_id, after | acknowledged:boolean |
| host.pty.read | session_id, after | Pty.read snapshot: bytes,next,end,exitStatus,failed,inputSequence |

Legacy host.pty.changed notifications contain session heads (session_id,start,end,
exit_status,failed), delivered by owned handles' onChanged listeners. These are
coalesced hints, not output or process completion proof: output_heads may report
exit before PTY EOF. Gateway suppresses changed on the entire connection after
its first subscribe, even after unsubscribe. Use streaming for normal output.
Legacy readers must read initially and after reconnect; onChanged is not a
lossless event log. SDK exposes all eight existing RPC methods without a generic
RPC escape hatch or internal Gateway services.

Dimensions: cols/rows 1..1000, optional pixel_width/pixel_height u16.
Create keys are execution-scoped, max 128 bytes, deduplicate identical parameter
objects, limited to 64 keys and 8 active PTYs. A retry must keep the exact key and
parameters. SDK generates a key and allows one transport-ambiguous create retry.
An unresolved create can remain leased for up to five minutes; no new create is
silently substituted. Canceling a sent operation cannot undo Gateway side effects.

Inputs: maximum 16384 bytes, next sequence only. Gateway remembers 64 accepted
frames / 128 KiB, and accepts retries only for identical remembered bytes and
sequence. Acceptance proves queue admission, not shell execution. SDK serializes
writes, queues at most 16, and never automatically retries input. After ambiguous
delivery, invalid ACK or host.input_outcome_unknown, later input is blocked.
host.input_backpressure proves nonacceptance and permits another write.

Output notification host.pty.output includes session_id, stream_id, after, bytes,
next, end, exit_status:null|u32, failed:boolean (plus input_sequence). Error
notifications may contain only identifiers and error:host.*. Byte cursors are
monotone; next=after+bytes.length. Retained output ring is 256 KiB. Frames are
at most 16 KiB; stream credit is 64 KiB and 64 data frames. Expired cursors are
host.output_cursor_expired, never a request to silently skip bytes or spawn a shell.
An exit status is a process state, not a transport failure. Consume through end
before considering output complete; failed is supervision failure.

SDK callback delivery does NOT consume output. frame.ack explicitly declares
cumulative consumption through frame.next, including all earlier frames. ACKs
serialize; use them after the actual downstream consumer finishes. Reconnect
replays from the last confirmed consumed cursor, potentially duplicating data;
applications should tolerate replay. ACK receipts from old connections are
fenced. Exactly-once downstream display is not guaranteed. Cursor arithmetic
uses safe integers in TypeScript; values beyond 2^53-1 are rejected, not rounded.
Confirmed ACK state is applied synchronously while dispatching its response,
before subsequent output messages, even in the same ws receive stack. Sending
an ACK alone does not advance the consumed cursor. Partial cumulative ACKs
remove only frame ends at or below the confirmed cursor from the outstanding
64-frame window. Zero-byte process-state notifications do not consume data credit.
frame.streamId changes on replacement/replay: discard old queued unconsumed
frames, retain a downstream accepted cursor and trim accepted replay prefixes.
read does not ACK a stream or change input-sequence ownership.

## Ownership, cancellation and bounds

One SDK context owns only PTYs it creates. No attach or adoption API in v1.
One output subscription per handle. dispose unsubscribes locally, invalidates
receipts and removes callbacks, without killing the PTY. Gateway has no
unsubscribe method: local disposal stops ACK credit and ignores residual output.
The remote stream remains bounded by 64 KiB / 64 data frames, is replaced by
subscribe for the same session, and is removed by PTY close or connection close.
Other operations and subscriptions retain their connection and recovery budgets
(three attempts over each subscription lifetime). A failed subscription
is disposed and reports onError. Re-subscribe explicitly to start a new budget.
No timers loop on connection failure.
Initial subscribe shares that same finite recovery budget. A transport-generation
check after subscribe detects a disconnect immediately following its response,
including a synchronous response/error burst before Promise continuations run.

PTY close stops its timers/subscription and asks Gateway to destroy the process.
Context close waits for pending creates, closes owned handles, closes transport
and reports sdk.cleanup_incomplete if remote destruction was not confirmed,
including a create with an unknown result or any previously failed PTY close.
Unknown creates remain tracked across their one same-key retry until a valid
session response resolves identity. A refusal before send creates no uncertainty;
a refusal of a retry does not erase the earlier unknown outcome. Tracking of
unresolved creates and owned handles is bounded by the context's eight-slot limit.
Successful terminal close requires closed:true and releases ownership; a failed
close remains owned with its settled rejection, so repeated close calls are
idempotent and context close reports incomplete cleanup. No discovery API is used.
Local disposal is guaranteed even on that error; Gateway lease/revocation is the
fallback for remote cleanup. No signals, process.exit, HTTP server, or port choice.
An idle PTY receives one keepalive every ten seconds, with at most one in flight.
Local capacity, transport errors, host.capacity and host.operation_failed allow
up to three consecutive failed heartbeats; a successful alive:true resets that
budget. Recovery never creates a shell. After three failures or 240 seconds
without confirmed keepalive, sdk.lease_unconfirmed stops heartbeats and local
subscription delivery. This is uncertainty, not proof of expiry. Other Host
errors (including session_expired, session_unavailable and revoked) stop them
immediately with the original code. Operations remain usable during transient
failures. Close/revocation aborts an in-flight heartbeat and stops the interval;
context close still attempts cleanup. Gateway's five-minute lease remains the
authority, not the SDK's shorter recovery budget.

RPC deadline 10 seconds, connection handshake deadline 10 seconds, max 64 calls,
max 64 queued ACK calls per subscription,
128 KiB socket send-buffer threshold, 128 KiB receive payload. Cancellation before
send is sdk.cancelled; cancellation/timeout/disconnect after send is
sdk.delivery_unknown. It does not retract an operation. Queued input cancellation
is observed before it can send. Stream AbortSignal disposes the subscription.

## Compatibility limits and sources

Inspected production sources in ../pioneer: crates/gateway/src/host_api/{mod,
pty,stream}.rs, transport/http/apps.rs, message/apps/runtime.rs; desktop-apps/src/lib.rs;
client/src/apps.rs. Terminal sources: server.ts, lib/gateway-host.ts,
lib/host-theme.ts, app/layout.tsx. Gateway source is authoritative.
Terminal's automatic callback ACK and localized HostError messages are application
choices and deliberately not shared. Its watch loop can continue retrying; SDK
uses a finite budget. Gateway has legacy read/changed notifications but no
capability discriminator for streaming. SDK requires the inspected streaming
methods; an older host advertising only host.pty can reject them with
host.method_not_allowed. Future protocol capability granularity is a proposal,
not a negotiation implemented here.

Local dev URL registration is separate and does not provision backend authority.
No dependency on unfinished dev internals; configuration loading is separate from
transport. Python/Rust SDKs, framework bridges, Terminal integration and dev
end-to-end integration remain separate work.

## Application language

Desktop sends `{ type: "pioneer.locale", locale: { lang: "en" } }` on open
and after a language change. `locale` may contain additional regional settings
in future versions. The same sender validation as the theme applies.

`app.locale.lang.current` is `null` until the host sends a valid language tag.
`app.locale.lang.subscribe(listener)` delivers the current tag synchronously
when available, then delivers changes and returns an unsubscribe function.
