# RiiMail Backend Documentation

This document describes the **current backend that is actively used by the app today**.

It is based on the Rust/Tauri backend under `src-tauri/src/` and the frontend call sites under `src/`.

## Scope of this document

This documentation covers the backend paths that are **currently wired into the running app**:

- Tauri app startup and runtime state
- setup and login
- returning-user auto-login
- IMAP session lifecycle
- initial mailbox sync and manual refresh
- SQLite persistence
- SMTP send flow
- AI email draft generation
- spam/phishing rating through the in-process local inference provider
- logout and cleanup
- async/multi-threaded execution model

This document intentionally **does not treat dormant or not-currently-wired code as active backend behavior**. In particular:

- the deleted external RPC spam-rating path is no longer part of the active backend; spam rating now uses the local-inference provider in `llm/`
- `Drafts` and `Trash` exist in enums, but the active backend mailbox sync flow only uses `INBOX`, `Sent`, and `Spam`
- `InitStatus::ReturningSigned` exists, but the current auto-login path returns `SignedIn`

View the high-level diagram here: `high_level.puml`

---

## 1. Backend at a glance

### Main backend entrypoints

- `src-tauri/src/main.rs`
- `src-tauri/src/lib.rs`

### Main backend responsibilities

The active backend is responsible for:

- bootstrapping the Tauri app
- loading config from the app config directory
- establishing IMAP connections
- fetching and caching emails into SQLite
- exposing mailbox fetch/refresh commands to the frontend
- securely storing/retrieving passwords through the `keyring`-backed password manager and native platform stores
- sending outbound emails through SMTP
- generating email drafts through the in-process LLM agent
- rating emails for spam/phishing using a local llm model
- cleaning up config and cached mail on logout

### Current frontend-facing backend surface

The frontend currently invokes these Tauri commands:

- `check_app_status`
- `config_setup`
- `login`
- `open_main_window`
- `inbox_email_populated`
- `sent_email_populated`
- `spam_email_populated`
- `inbox_initial_email_populated`
- `sent_initial_email_populated`
- `spam_initial_email_populated`
- `fetch_emails`
- `refresh_emails_handler`
- `send_email`
- `email_generator`
- `rater`

Logout is currently driven through the **native menu event** in `src-tauri/src/lib.rs`, which calls `logout_with_state(...)`.

---

## 2. Runtime architecture

### `src-tauri/src/main.rs`

`main.rs` is thin:

- loads `.env` via `dotenv`
- reads:
  - `OTLP_COLLECTOR_ENDPOINT`
  - `RUST_LOG`
- initializes tracing via `riimail_lib::tracing::init_subscriber(...)`
- starts the app via `riimail_lib::run().await`

### `src-tauri/src/lib.rs`

`run()` builds the real backend runtime. It:

- creates channel pairs for:
  - first-time login IMAP config
  - returning-user IMAP config
  - IMAP commands
  - logout completion
  - first-page population notifications
- starts the IMAP worker via `workers::worker(...)`
- registers shared application state with `tauri::Builder`
- registers the Tauri commands used by the frontend
- configures the app menu and logout handler
- adjusts window size depending on whether local backend state already exists

### Shared state registered into Tauri

`lib.rs` manages these key runtime objects:

- `ArcSwap<AppState>`
  - global initialized vs fresh app state
- `ImapClientChannelTx`
  - first-time login config sender
- `ReturningUserImapClientChannelTx`
  - returning-user login config sender
- `UnboundedSender<ImapCommand>`
  - runtime IMAP command sender
- `SharedFetchManager`
  - shared cancellation-token holder
- `InboxPopulateUpdateState`
- `SentPopulateUpdateState`
- `SpamPopulateUpdateState`
- `InitialDbPopulation`
  - stores oneshot receivers used to notify the frontend when the first usable page has landed in SQLite

### Global flags

Defined in `src-tauri/src/lib.rs`:

- `LOGGED_IN: LazyLock<Arc<Mutex<bool>>>`
- `LOGGING_IN: LazyLock<Arc<Mutex<bool>>>`
- `FETCH_MANAGER: LazyLock<Arc<FetchManager>>`

These are used to coordinate login/logout state and cancellation of long-running fetch work.

---

## 3. Configuration and local state

### Config file location

The backend stores config in the Tauri app config directory as:

- `config.json`

The SQLite database lives under the Tauri app data directory as:

- `data/<sqlite_db>`

Configuration is resolved from `app.path().app_config_dir()`, while the database is resolved from `app.path().app_data_dir()`. On macOS, both app-scoped directories resolve to `~/Library/Application Support/<bundle-id>/`, so the database path is:

- `~/Library/Application Support/com.seunaminu.riimail/data/<sqlite_db>`

### `src-tauri/src/config.rs`

The active config shape is:

- `imap_server_url`
- `smtp_relay_url`
- `imap_port`
- `sqlite_db`
- `accounts`
- `provider`
- `default_model`
- `api_key`

### What is actively used from config today

Actively consumed by the current backend:

- `imap_server_url`
  - used to connect/login to IMAP
- `smtp_relay_url`
  - used to build the SMTP transport
- `imap_port`
  - used by IMAP TCP/TLS setup
- `sqlite_db`
  - used to locate the local SQLite file
- `accounts`
  - the first account is used for return-login lookup and SMTP sender identity
- `default_model`
  - used by the draft-generation LLM agent
- `api_key`
  - passed into the draft-generation LLM agent

Present in config but **not meaningfully consumed by the active backend flow**:

- `provider`
  - written during setup, but the active Rust flow derives provider from the IMAP hostname instead

### Provider resolution

`src-tauri/src/handlers/mod.rs` currently resolves provider like this:

- if the IMAP server contains `yahoo` -> `Provider::Yahoo`
- otherwise -> `Provider::Gmail`

So provider is inferred from the IMAP host, not from the saved `config.provider` field.

---

## 4. Setup, login, and startup flow

## 4.1 Setup flow

### `src-tauri/src/handlers/configuration.rs::config_setup`

This is called from `src/setup.js`.

It:

1. reads environment configuration and derives known provider settings
2. builds `Config`
3. determines provider from the IMAP server string
4. initializes the SQLite schema for that provider via `db::init_db(...)`
5. writes `config.json` into the app config directory

### Environment-backed setup values

`config_setup` currently reads:

- `SQLITE_DB` default: `emails.db`
- `SMTP_RELAY_URL`: optional override for automatic SMTP discovery
- `MODEL` default: `gemma4:e4b`
- `LLM_API_KEY` default: `ollama`
- `LLM_PROVIDER`: optional

When `SMTP_RELAY_URL` is absent, setup builds SMTP candidates from exact known Yahoo, Gmail, and Outlook endpoints plus common custom-server conventions such as `imap.example.com` → `smtp.example.com` and `mail.example.com` → `mail.example.com`/`smtp.example.com`. Candidates are probed concurrently over TCP port 465, matching the current implicit-TLS SMTP transport. If none are reachable, setup returns an `SmtpDiscovery` error and the custom setup form asks the user for the SMTP hostname. An explicit form or environment value always takes precedence.

`LLM_PROVIDER` is saved into the config but is not part of the email provider-selection path.

## 4.2 Startup status check

### `src-tauri/src/handlers/configuration.rs::check_app_status`

This is called from `src/login.js` on app startup.

Current behavior:

- if `config.json` is missing or invalid:
  - resize window to compact auth mode
  - return `InitStatus::Setup`
- if config exists:
  - try to retrieve the password through the password manager for the first account in `config.accounts`
- if no stored password is found:
  - resize to compact auth mode
  - return `InitStatus::Login(None)`
- if stored password exists:
  - create SQLite pool
  - build SMTP transport
  - send IMAP config to the returning-user login channel
  - wait for worker login result
  - build initialized app state
  - expand the window
  - return `InitStatus::SignedIn`

### Important current note

Although `InitStatus::ReturningSigned` exists in the enum, the active auto-login path currently returns:

- `InitStatus::SignedIn`

## 4.3 Explicit login flow

### `src-tauri/src/handlers/login.rs::login`

This is called from `src/login.js` after the user submits credentials.

Current login flow:

1. set `LOGGING_IN = true`
2. load `config.json`
3. append the username to `config.accounts`
4. save `config.json`
5. initialize backend state via `handle_initialization(...)`
6. send `ImapClientConfig` to the worker over the first-time login channel
7. await a oneshot login result from the worker
8. on success, store the password through the password manager
9. create a fresh logout cancellation token hierarchy
10. send `ImapCommand::FetchEmails(MailBox::Inbox, provider, fetch_token)`
11. build `AppState::Initialized(...)`
12. set `LOGGING_IN = false` and `LOGGED_IN = true`

### `handle_initialization(...)`

This helper creates the initialized service set:

- provider from IMAP host
- SQLite pool
- password manager backed by `keyring`
- SMTP transport with current credentials
- LLM email-generation agent
- account list (currently one active account)

### Current account model

The config has an `accounts: Vec<String>`, but the active backend behaves like a **single-account app** in practice:

- first stored account is used for return-login lookup
- first account is used as the SMTP sender identity
- `send_email` reads `accounts[0]`

---

## 5. IMAP and email sync architecture

### Relevant files

- `src-tauri/src/imap.rs`
- `src-tauri/src/workers/imap_session.rs`
- `src-tauri/src/email_cache/fetcher.rs`
- `src-tauri/src/email_cache/mod.rs`
- `src-tauri/src/db/mod.rs`
- `src-tauri/src/db/emails_db.rs`

## 5.1 IMAP connection setup

### `src-tauri/src/imap.rs::init_imap_client`

The backend:

1. opens a TCP connection with `tokio::net::TcpStream`
2. wraps it with `async_native_tls`
3. creates an `async_imap::Client`

The active connection is therefore:

- async TCP
- async TLS
- async IMAP session

## 5.2 Worker model

### `src-tauri/src/workers/imap_session.rs::worker`

The worker is the main long-lived background task for mail operations.

It owns runtime mail state such as:

- primary authenticated IMAP session
- background authenticated IMAP session
- SQLite pool reference
- refresh ticker
- logout state

It listens on:

- first-time login config channel
- returning-user login config channel
- IMAP command channel

## 5.3 Current mailbox scope

The active backend sync path currently supports:

- `INBOX`
- `Sent`
- `Spam` (resolved to the server's `\\Junk` special-use mailbox when advertised, otherwise `Spam`)

`Drafts` and `Trash` exist in the `MailBox` enum, but they are not part of the active sync implementation:

- initial population for those variants is `unimplemented!("Coming soon")`
- current frontend sync uses `INBOX`, `Sent`, and `Spam`

## 5.4 Initial sync behavior

### Trigger point

After login, the frontend/backend flow only sends one explicit initial fetch command:

- `ImapCommand::FetchEmails(MailBox::Inbox, provider, token)`

### What actually happens next

In `email_cache::fetch_emails(...)`:

- the requested mailbox is fetched on the primary session
- the requested Inbox is fetched on the primary session
- if a background session exists, the backend spawns a task that fetches `Sent` and then `Spam` on that session

So in the current app:

- login triggers an Inbox fetch command
- that Inbox fetch starts a concurrent Sent bootstrap in the background
- the same background session then bootstraps Spam after Sent, avoiding a third IMAP connection

### Skip behavior when data already exists

`fetch_emails(...)` checks whether the normalized mailbox already has message rows.

If rows already exist, it returns early with `FetchResult::Populated` and does not run a full IMAP bootstrap for that mailbox.

That means the expensive initial fetch is effectively only for an empty mailbox table.

## 5.5 Initial sync mechanics

### `src-tauri/src/email_cache/fetcher.rs::handle_email_population`

For full mailbox population, the backend:

1. selects the mailbox with `session.select(...)`
2. calls:
   - `UID FETCH 1:* (UID FLAGS BODY.PEEK[])`
3. streams IMAP messages incrementally
4. converts each message into `StandardEmail`
5. batches inserts into SQLite
6. records the highest UID seen
7. updates folder counts
8. persists the high-water UID into `mailboxes.highest_uid_seen`

### Insert batching

The initial batch size is currently:

- `100`

Messages are inserted in chunks of 100 via `populate_storage(...)`.

### Important UI-visible detail

The "initial population complete" event does **not** mean the entire mailbox has finished syncing.

Current behavior:

- once the first batch is inserted into SQLite
- the worker sends a oneshot notification
- the frontend can render the first usable page immediately
- the rest of the mailbox may still be streaming in afterward

This is why startup can feel responsive even while a large mailbox is still being imported.

## 5.6 Incremental refresh behavior

### `src-tauri/src/email_cache/fetcher.rs::fetch_latest`

Manual refresh uses the stored last UID.

The backend:

1. selects the mailbox
2. reads `highest_uid_seen` from the mailbox row
3. searches IMAP using `last_uid + 1:*`
4. fetches only new UIDs
5. for Inbox only, rates newly fetched messages with the local spam rater; messages labelled `Spam` with a score greater than `0.8` are collected
6. moves those high-confidence messages atomically with IMAP `UID MOVE` to the resolved Spam/Junk mailbox and omits them from the local Inbox cache
7. inserts the remaining messages into SQLite
8. updates `highest_uid_seen`
9. returns:
   - count of new emails
   - total mailbox size reported by IMAP

This is the active refresh path used by the frontend refresh button.

---

## 6. Deep dive: multi-threading, async tasks, and concurrency

This is the most important section if you want to understand how the backend actually runs.

## 6.1 It is async-first, not thread-per-feature

The backend uses Tokio throughout.

Because `main` is annotated with `#[tokio::main]`, the app runs on a Tokio runtime. In practice, the system is best understood as:

- **one async application**
- with **multiple concurrent tasks**
- scheduled by Tokio across runtime worker threads

So when people say "multi-threaded" here, the accurate description is:

- the runtime may use multiple OS threads
- but the code is structured primarily around **async tasks, channels, mutexes, and cancellation tokens**
- not around manually created OS threads

## 6.2 The key concurrency primitive is the IMAP worker task

`worker(...)` immediately does:

- `tokio::spawn(async move { ... })`

That creates one long-lived background task which acts like a mail coordinator.

Inside that task, the worker waits on multiple inputs using `tokio::select!`:

- login config messages
- returning-user login config messages
- IMAP commands
- a periodic ticker

This gives the backend a **single coordination loop** for IMAP lifecycle state.

## 6.3 Why there are two IMAP sessions

The worker holds:

- `initialized_session`
- `initialized_session_background`

Both are `SharedImapSession`, which is:

- `Arc<Mutex<Session<TlsStream<TcpStream>>>>`

That means:

- session ownership is shared with `Arc`
- only one async user at a time can operate on a given session because of the `Mutex`

### Why this matters

A single IMAP session is stateful:

- mailbox selection changes session state
- concurrent commands on one session would conflict

So the backend uses **two authenticated sessions**:

- primary session
- background session

That allows current active behavior such as:

- fetching `INBOX` on one session
- fetching `Sent` at the same time on the second session
- subsequently selecting `Spam` on the background session after Sent has completed

without the two mailbox selections stepping on each other.

## 6.4 Current concurrency during login/bootstrap

After login succeeds, the app sends only one `FetchEmails` command for `INBOX`.

Inside `fetch_emails(...)`:

- the Inbox fetch runs on the primary session
- a background task is spawned with `tokio::spawn(...)`
- that background task fetches `Sent`, then `Spam`, on the second IMAP session

So current startup concurrency looks like this:

1. login finishes
2. worker already has two authenticated IMAP sessions
3. Inbox bootstrap starts
4. Sent bootstrap starts in a spawned async task
5. Inbox and Sent write into SQLite concurrently
6. Spam bootstrap begins on the background session after Sent completes
7. frontend receives progress and first-page-ready notifications

## 6.5 Current concurrency during manual refresh

When the frontend calls `refresh_emails_handler(...)`:

1. a oneshot response channel is created
2. the handler sends `ImapCommand::RefreshEmails { ... }`
3. the worker handles the command
4. the worker calls `fetch_latest(...)`
5. the worker responds on the oneshot channel with `RefreshSummary`
6. the handler reads the newly inserted rows from SQLite and returns them to the frontend

This is command/response concurrency, not background fire-and-forget.

## 6.6 Current progress/event model

Progress tracking uses:

- `AtomicU8` values wrapped in shared state
- polling commands that emit frontend events every 100ms

### How Inbox/Sent/Spam progress works

During initial population:

- each streamed message updates a percentage based on IMAP `exists`
- that percentage is stored into:
  - `INBOX_POPULATE_UPDATE`
  - `SENT_POPULATE_UPDATE`
  - `SPAM_POPULATE_UPDATE`

Meanwhile, the commands:

- `inbox_email_populated`
- `sent_email_populated`
- `spam_email_populated`

run their own loop:

- read the atomic percentage
- emit Tauri events:
  - `inbox-population-progress`
  - `sent-population-progress`
  - `spam-population-progress`
- stop when progress reaches 100

So the UI gets progress updates by **polling shared progress state and re-emitting events**, not by direct push from the IMAP fetch loop.

## 6.7 First-page-ready notifications use oneshot channels

`InitialDbPopulation` stores three oneshot receivers:

- one for Inbox
- one for Sent
- one for Spam

The fetcher sends these when the first usable batch is stored; an empty or unavailable Spam mailbox also completes its receiver so startup is not blocked.

The commands:

- `inbox_initial_email_populated`
- `sent_initial_email_populated`
- `spam_initial_email_populated`

await those receivers and then emit:

- `inbox-initial-population-complete`
- `sent-initial-population-complete`
- `spam-initial-population-complete`

This is how the frontend knows when it can start rendering data from SQLite without waiting for the full mailbox import to finish.

## 6.8 Cancellation model

Cancellation is handled with `tokio_util::sync::CancellationToken`.

### Stored tokens

`FetchManager` contains:

- `logout_token`
- `refresh_token`

### Current use

On login:

- the logout parent token is replaced with a new token
- a child token is passed into the initial fetch command

For refresh:

- the worker creates a child of `refresh_token`
- that token is passed into `fetch_latest(...)`

On logout:

- both parent tokens are cancelled
- ongoing fetch/refresh work can stop cooperatively

### What cancellation looks like in fetch code

The fetcher repeatedly checks:

- `cancel_token.is_cancelled()`
- `cancel_token.cancelled()` in `tokio::select!`

When cancellation wins, the fetcher returns:

- `Error::ThreadCancel`

So cancellation is cooperative and explicit throughout long-running mail operations.

## 6.9 Automatic periodic refresh: present in code, not active in the current flow

The worker contains a 60-second ticker and code intended to periodically refresh mailboxes. When that ticker branch is enabled, it refreshes Inbox and Sent concurrently, then refreshes Spam on the background session so Inbox messages moved by the spam rater can enter the Spam cache in the same cycle.

However, in the current implementation shown in `src-tauri/src/workers/imap_session.rs`:

- `database_initialized` starts as `false`
- `providers` starts empty
- this file does not currently populate those values before the ticker branch is gated on them

So the documented, code-accurate statement for the current backend is:

- **manual refresh is active**
- **automatic periodic refresh scaffolding exists in the worker**
- **but it is not effectively enabled by the current code path**

That is why the frontend’s explicit refresh flow is the reliable active mechanism today.

---

## 7. SQLite storage model

### `src-tauri/src/db/mod.rs`

The backend creates a SQLite database under the app config directory and enables:

- `PRAGMA journal_mode = WAL`
- `PRAGMA synchronous = NORMAL`
- `PRAGMA foreign_keys = ON`

### Tables actively used

The schema is provider-independent and created through SQLx migrations:

- `accounts`
- `mailboxes`
- `messages`
- `message_addresses`
- `labels` and `message_labels`
- `message_content`
- `mime_parts` and `part_cache`
- `drafts`, `draft_addresses`, and `draft_attachments`
- `cache_deletion_queue`

IMAP UIDs are constrained by `(mailbox_id, uid)`. Mailbox rows store server counts,
`UIDVALIDITY`, UID cursors, and sync timestamps. Decoded message bodies are stored separately
from envelope metadata. Raw MIME blobs are not persisted. MIME structure and attachment-cache
metadata have dedicated tables; cached attachment bytes live in the app-owned filesystem cache.

### Storage write behavior

`populate_storage(...)` writes inside a transaction, decomposes fetched messages into normalized
metadata, address, label, and content rows, and reconciles read state on duplicate mailbox UIDs
without replacing already cached content.

### Read behavior

`get_emails(...)`:

- reads a page of rows ordered by descending datetime
- converts stored rows back into `CompleteEmail`
- then handlers map them into `FrontendEmail`

---

## 8. Email parsing and frontend shaping

### `src-tauri/src/email_cache/mod.rs`

The backend stores mostly raw mail content, then reconstructs frontend-friendly objects when reading from SQLite.

### Main mail representations

- `StandardEmail`
  - near-storage/transport form
- `CompleteEmail`
  - parsed message with content details
- `FrontendEmail`
  - shape returned to the frontend

### What gets extracted

From parsed email bodies, the backend derives:

- subject
- sender name
- sender email
- preview text
- html body
- text body
- attachment ids
- part ids
- raw full message

### Folder mapping behavior

`map_folder_and_starred(...)` interprets labels into frontend-friendly values like:

- `inbox`
- `sent`
- `archive`
- starred flag

### Important current limitation

The backend actively syncs `INBOX`, `Sent`, and `Spam`; `Drafts` and `Trash` are still not server-synced.

The frontend does show a `Trash`/archive-style folder, but that is currently derived from cached/frontend state and label mapping rather than from a real backend Trash mailbox sync API.

---

## 9. Frontend-facing commands and what they do now

## 9.1 Setup and auth

### `check_app_status`

Used by `src/login.js`.

Returns whether the app should:

- go to setup
- stay on login
- enter signed-in mode via successful auto-login

### `config_setup`

Used by `src/setup.js` with the IMAP host/port and an optional user-supplied SMTP hostname.

Discovers or accepts the SMTP relay, writes config, and prepares the DB schema.

### `login`

Used by `src/login.js`.

Authenticates, stores credentials, initializes app state, and kicks off initial sync.

### `open_main_window`

Used by `src/login.js` after successful login.

Reuses the current auth window, expands it, and navigates it to the main app UI.

## 9.2 Sync and mailbox data

### `fetch_emails`

Used by `src/mail-app/sync.js`.

Reads a page of emails from SQLite for a mailbox/provider pair.

Important current behavior:

- it is a DB read API
- it does not itself trigger an IMAP refresh
- the frontend uses it for pagination and bootstrap reads
- **returns `totalEmails` count**: queries the actual row count from the mailbox table using `get_table_row_count()` and includes it in the response, eliminating the need for hardcoded email counts in the frontend

### `refresh_emails_handler`

Used by `src/mail-app/sync.js`.

Requests incremental IMAP refresh, then returns the newly added rows plus summary counts.

### `inbox_email_populated` / `sent_email_populated` / `spam_email_populated`

Used by `src/mail-app/init.js`.

Continuously emit progress events during initial bootstrap.

### `inbox_initial_email_populated` / `sent_initial_email_populated` / `spam_initial_email_populated`

Used by `src/mail-app/init.js`.

Emit completion events when the first renderable batch is written.

## 9.3 Outbound email and AI

### `send_email`

Used by `src/mail-app/init.js`.

Builds a message with Lettre and sends it through the initialized SMTP transport.

Current behavior:

- sender is derived from `accounts[0]`
- `to`, `cc`, and `bcc` are validated and converted into `Mailbox`
- `contentType` is parsed, defaulting to plain text if parsing fails

### `email_generator`

Used by `src/mail-app/init.js`.

Runs the configured in-process LLM agent to generate a draft email from free-form user thoughts.

Current active implementation:

- uses `init_llm_agent(...)`
- provider is hardcoded to `llm::providers::Providers::Ollama`
- model comes from `config.default_model`
- API key comes from `config.api_key`
- `SearchEmailsTool` is registered as a tool

### `rater`

Used by `src/mail-app/init.js`.

Serializes the selected email and runs it through the initialized local spam-classification agent. The returned inference JSON is converted into `SpamRating`.

---

## 10. Active LLM behavior

## 10.1 Spam/phishing rating

### Files

- `src-tauri/src/handlers/llm.rs`
- `src-tauri/src/llm/mod.rs`
- `llm/src/providers/local_inference.rs`
- `llm/local_inference.py`
- `local-model/`

### Current active path

`rater(...)`:

1. builds an `Email` from the frontend command arguments
2. serializes it to JSON
3. calls `initialized.local_inference.agent().chat(...)`
4. invokes the Python `predict(...)` function through PyO3
5. parses the returned JSON into `SpamRating`

The local inference agent is initialized as part of login/returning-user startup. macOS and Linux packages include the model, Python entrypoint, standalone Python 3.12 runtime, and pinned dependencies. `initialize_local_inference()` resolves these assets from the app resource directory, sanitizes inherited Python environment variables, explicitly initializes PyO3, restricts `sys.path` to bundled paths, and validates the origins of `torch` and `transformers`.

`SpamRating` returns:

- `label`
  - `Ham`
  - `Spam`
  - `Phishing`
- `score`

Unlike the removed RPC client, this in-process path does not currently add a network deadline, connection retry loop, or RPC-specific crash handling.

## 10.2 Draft generation

Draft generation is separate from spam rating. The active backend builds an Ollama-backed LLM agent in-process during initialization, and `email_generator(...)` calls:

- `initialized.llm_agent.agent().schema_chat(&thoughts).await`

The current backend therefore has **two distinct in-process AI paths**:

1. **PyO3/PyTorch/Transformers local inference** for spam/phishing rating
2. **Ollama-backed agent** for draft generation

## 10.3 Removed path

The external `tarpc`/`rpc-agent` spam-rating client and its `RPC_SERVER` configuration have been removed. OpenTelemetry still uses gRPC transport independently; that telemetry transport is unrelated to the deleted application RPC service.

---

## 11. Logout and cleanup

### `src-tauri/src/handlers/menu.rs::logout_with_state`

Current logout flow:

1. send `ImapCommand::Logout` to the worker
2. cancel `logout_token`
3. cancel `refresh_token`
4. remove `config.json`
5. wait for logout confirmation from the worker over the logout channel
6. delete the local `data` directory
7. reset `AppState` to `Fresh`

### Worker-side logout behavior

On `ImapCommand::Logout`, the worker:

- logs out primary IMAP session if present
- logs out background IMAP session if present
- clears session/pool-related state
- sets `LOGGED_IN = false`
- sends logout completion

### Frontend effect

The menu logout path also emits:

- `app://logged-out`

The frontend listens for that event and redirects to `/login.html`.

---

## 12. Current execution flow summary

### Fresh install

1. app starts
2. `check_app_status` returns `Setup`
3. frontend opens `setup.html`
4. user submits IMAP server and port
5. `config_setup` writes config and initializes DB
6. frontend redirects to login page

### Normal login

1. user submits username/password
2. `login` initializes services
3. worker authenticates two IMAP sessions
4. backend stores the password through the password manager
5. backend sends initial Inbox fetch command
6. fetcher starts Inbox + concurrent Sent bootstrap, followed by Spam bootstrap on the background session
7. first pages land in SQLite
8. frontend receives initial-complete events and renders mail
9. user can paginate with `fetch_emails`
10. user can manually refresh with `refresh_emails_handler`; new high-confidence spam found in Inbox is moved to Spam/Junk and stored in the Spam cache

### Returning user

1. app starts
2. `check_app_status` finds config
3. backend retrieves the password through the password manager
4. worker authenticates IMAP in background
5. initialized state is restored
6. window is expanded and app enters signed-in mode

### Logout

1. user triggers menu logout
2. IMAP logout command is sent
3. cancellation tokens are cancelled
4. config and DB cache are removed
5. app emits logout event
6. frontend returns to login page

---

## 13. Current limitations and behavior notes

These are important if you want the docs to reflect reality rather than intent.

### `INBOX`, `Sent`, and `Spam` are active backend mailboxes

- current sync code populates and incrementally refreshes these three mailboxes
- the Spam logical mailbox resolves to the IMAP `\\Junk` special-use mailbox when available
- `Drafts` and `Trash` are not active backend sync targets

### Current app is effectively single-account

- config stores `accounts: Vec<String>`
- active runtime behavior uses the first account for password-manager lookup and SMTP sender identity

### Auto-refresh scaffolding exists, but manual refresh is the active path

- the worker has a ticker-based refresh branch
- current code does not fully activate that branch
- frontend manual refresh is the dependable current behavior

### Local inference bundles are self-contained

- the model is not stored in the GitHub repository; builders must download [`seuun/spam-rater-local-model`](https://huggingface.co/seuun/spam-rater-local-model) into the repository-root `local-model/` directory before running or packaging the app
- use `git clone https://huggingface.co/seuun/spam-rater-local-model local-model` with Git LFS, or `hf download seuun/spam-rater-local-model --local-dir local-model`; verify that `config.json` and `model.safetensors` contain real downloaded data rather than LFS pointers
- the Python entrypoint is `llm/local_inference.py` and model loading is forced into offline/local-files-only mode
- `packaging/macos-arm64/runtime.lock.json` and `packaging/macos-intel/runtime.lock.json` independently pin native standalone Python archives and SHA-256 checksums
- their matching `requirements.txt` files pin PyTorch, Transformers, and complete dependency sets without permitting source builds
- `src-tauri/tauri.macos.arm64.conf.json` and `src-tauri/tauri.macos.intel.conf.json` place `libpython3.12.dylib` in `Contents/Frameworks` and the Python home in `Contents/Resources/python`
- `packaging/linux-x86_64/runtime.lock.json` pins the Linux x86_64 Python archive; its requirements pin CPU-only PyTorch and all Python dependencies
- `src-tauri/tauri.linux.conf.json` contains Linux bundle settings; `src-tauri/tauri.linux.bundle.conf.json` adds the staged Python runtime and model as package resources when `packaging/linux-x86_64/build.sh` builds release packages. Keeping staged resources out of the automatically loaded Linux config lets CI compile without downloading the model; the executable uses an `$ORIGIN` runpath to load the bundled `libpython`
- Linux `.deb` packages target Ubuntu 22.04+ x86_64 and are built in the Ubuntu 22.04 amd64 Docker image with `npm run build:linux`; the host GPG key signs a detached `.asc` signature after the container build, and is never mounted into Docker. Use `npm run build:linux:shell` to enter the container and run the builder manually, then `npm run sign:linux -- <package.deb>` on the host; or use `npm run build:linux:native` on native x86_64 Linux.
- production runtime initialization does not discover Homebrew, virtualenv, home-directory, or `PATH` Python installations
- local development must use `npm run dev`, which selects the matching platform wrapper to stage the runtime and configure PyO3's link/load environment; invoking `cargo tauri dev` directly can link the debug executable to a machine-local Python
- macOS 14 is the minimum supported release because of the pinned PyTorch wheels; native Intel package staging, inference, and audit must pass before publishing an Intel DMG

### Password management

- The password manager uses the `keyring` crate's native platform backends: Apple Keychain on macOS, the native credential store on Windows, and Secret Service on Linux.
- Password-manager availability depends on the platform and, on Linux, a running Secret Service implementation.
- The opt-in Linux Secret Service round-trip test is run with `npm run test:keyring:linux` from a session with an unlocked provider.
- Keychain item access is authorized by macOS. The prompt choice matters: **Allow** grants the current request, while **Always Allow** records approval for the current app identity.
- Unsigned development builds may prompt more often than a packaged, signed app because macOS can treat their executable/signing identity differently. Validate this behavior on the final signed build; do not assume it will be identical to development.
- Account identifiers are canonicalized to ASCII lowercase before reads, writes, and deletes. This prevents casing-only duplicates such as `USER@example.com` and `user@example.com`. On macOS, stale generic-password items can be removed manually in Keychain Access.

---

## 14. File map for the active backend

### Core runtime

- `src-tauri/src/main.rs`
- `src-tauri/src/lib.rs`
- `src-tauri/src/tracing.rs`

### Config and startup

- `src-tauri/src/config.rs`
- `src-tauri/src/handlers/configuration.rs`
- `src-tauri/src/handlers/login.rs`

### IMAP and sync

- `src-tauri/src/imap.rs`
- `src-tauri/src/workers/mod.rs`
- `src-tauri/src/workers/imap_session.rs`
- `src-tauri/src/email_cache/fetcher.rs`
- `src-tauri/src/email_cache/mod.rs`

### Database

- `src-tauri/src/db/mod.rs`
- `src-tauri/src/db/emails_db.rs`

### Frontend command handlers

- `src-tauri/src/handlers/email.rs`
- `src-tauri/src/handlers/events.rs`
- `src-tauri/src/handlers/menu.rs`
- `src-tauri/src/handlers/llm.rs`

### AI and local inference

- `src-tauri/src/handlers/llm.rs`
- `src-tauri/src/llm/mod.rs`
- `llm/src/providers/local_inference.rs`
- `llm/local_inference.py`
- `local-model/`
- `packaging/macos-arm64/` and `packaging/macos-intel/`
- `src-tauri/tauri.macos.arm64.conf.json` and `src-tauri/tauri.macos.intel.conf.json`

---

## 15. Bottom line

The current RiiMail backend is an **async Tauri/Rust backend** built around:

- a Tokio runtime
- a long-lived IMAP worker task
- two authenticated IMAP sessions for safe concurrent mailbox work
- SQLite as the local mail cache
- SMTP for outbound mail
- an in-process Ollama-backed LLM agent for drafting
- an in-process PyO3/PyTorch/Transformers model for spam/phishing scoring

Its concurrency model is not "lots of raw threads"; it is mostly:

- async tasks
- channel-based coordination
- shared session locks
- cancellation tokens
- event/oneshot signaling to the frontend

That is the current backend shape the app is actually using today.
