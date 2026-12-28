# Mesub MCP server

Mesub is recurring and one-time payments on Solana, non-custodial. This is its [Model Context Protocol](https://modelcontextprotocol.io) server: a merchant connects their AI tool to it, and the agent can then read the Mesub projects of the merchant's organization, or the one project they pinned it to, and act on them, the way the merchant would in the dashboard.

It is a thin layer over the Mesub HTTP API. A tool is one call to that API and a mapping of its answer: no business logic lives here.

- [Status](#status)
- [Connect](#connect)
- [Tools](#tools)
- [What an agent can never do](#what-an-agent-can-never-do)
- [Security model](#security-model)
- [Limits](#limits)
- For whoever runs or changes the server: [How it works](#how-it-works), [How a connection works](#how-a-connection-works), [Run it locally](#run-it-locally), [Configuration](#configuration), [Development](#development), [Contributing](#contributing)

## Status

Hosted by Mesub at `https://mcp.mesub.io/mcp`, against the production API: there is nothing to install and nothing to run on the merchant's side.

What exists in this repository: the transport, authorization, the client for the Mesub API, and 31 tools. What it is tested against, on every push, is a stand-in for the Mesub API.

## Connect

For a merchant:

1. Add the server's address to your AI tool, as a remote MCP server.
2. The tool opens a Mesub page in your browser. Sign in to the dashboard.
3. Under Connect to, find the organization. Choose Whole organization, or pin the agent to one project under Or only one project. Nothing is chosen for you, unless you opened Connect agent inside a project of the dashboard in the last 15 minutes: that project is then the pin, and you can change it.
4. Read what the page lists, then authorize.

The address:

```text
https://mcp.mesub.io/mcp
```

A tool configured by a JSON file takes an entry like this one (some want `"type": "http"` beside the `url`):

```json
{
    "mcpServers": {
        "mesub": { "url": "<the address>" }
    }
}
```

A tool configured from a terminal takes the same two things, a name and the address. The words of the command are your tool's own, this is only its usual shape:

```sh
your-tool mcp add --transport http mesub <the address>
```

There is no API key to paste and none to create: the sign-in in the browser is the whole of it. An agent works on what you chose and nothing else: the projects of your organization, or the one project you pinned it to. A pinned connection reaches no other project: to work on another, connect again and choose it. `list_projects` says which projects a connection reaches, and every tool that changes something names its project.

## Tools

31 tools. Each describes itself and its arguments to the agent, so there is nothing to learn: ask in plain words. The last column is what the server tells the AI tool about each one, from which the tool decides whether to ask its user first.

<!-- tools:start (written by `pnpm readme:tools`, do not edit) -->

**Read** (19). They change nothing.

| Tool                      | What it does                               | What a client is told |
| ------------------------- | ------------------------------------------ | --------------------- |
| `ping`                    | Check the Mesub API                        | Read-only             |
| `search_docs`             | Search the Mesub documentation             | Read-only             |
| `list_projects`           | List the projects                          | Read-only             |
| `get_project`             | Read the project                           | Read-only             |
| `list_plans`              | List the plans                             | Read-only             |
| `get_plan`                | Read one plan                              | Read-only             |
| `list_offers`             | List the one-time offers                   | Read-only             |
| `list_accesses`           | List the accesses                          | Read-only             |
| `list_access_changes`     | List the prepared access changes           | Read-only             |
| `list_sales`              | List the one-time sales                    | Read-only             |
| `list_subscriptions`      | List the subscriptions                     | Read-only             |
| `get_subscription`        | Read one subscription                      | Read-only             |
| `check_access`            | Check a customer's access                  | Read-only             |
| `list_events`             | Read the event log                         | Read-only             |
| `list_upcoming_charges`   | List the upcoming charges                  | Read-only             |
| `get_overview`            | Read how the project is doing              | Read-only             |
| `list_webhooks`           | List the webhook endpoints                 | Read-only             |
| `list_webhook_deliveries` | List the deliveries to a webhook endpoint  | Read-only             |
| `get_webhook_secret`      | Reveal a webhook endpoint's signing secret | Read-only             |

**Act** (9). They change the project, or make Mesub call a server of the merchant.

| Tool                        | What it does                                | What a client is told                              |
| --------------------------- | ------------------------------------------- | -------------------------------------------------- |
| `update_project`            | Rename the project                          | Changes, marked destructive                        |
| `update_retry_policy`       | Change a plan's retry policy                | Changes, marked destructive                        |
| `set_plan_trial`            | Set or remove a plan's free trial           | Changes, marked destructive                        |
| `retry_charge`              | Retry a failed charge                       | Changes, marked destructive, reaches outside Mesub |
| `create_webhook`            | Create a webhook endpoint                   | Changes, reaches outside Mesub                     |
| `update_webhook`            | Change a webhook endpoint                   | Changes, marked destructive, reaches outside Mesub |
| `delete_webhook`            | Delete a webhook endpoint                   | Changes, marked destructive                        |
| `regenerate_webhook_secret` | Replace a webhook endpoint's signing secret | Changes, marked destructive                        |
| `send_test_webhook`         | Send a test webhook                         | Changes, reaches outside Mesub                     |

**Prepare** (3). It leaves the merchant something to review and sign or activate, and publishes nothing.

| Tool                    | What it does                     | What a client is told |
| ----------------------- | -------------------------------- | --------------------- |
| `prepare_plan`          | Prepare a plan to sign           | Changes               |
| `prepare_offer`         | Prepare a one-time offer         | Changes               |
| `prepare_access_change` | Prepare a change to the accesses | Changes               |

<!-- tools:end -->

What they have in common:

- A result is the API's answer in snake_case, with nothing the tool's output schema does not name. An answer that is not what the route serves is a tool error (`unexpected`), never passed on.
- A token amount is a string in the smallest unit of its mint, with a display value beside it (`amount_display: "9.99 USDC"`), worked out on the digits and never through a float. A plan's period has one too (`period_display: "every month (30 days)"`). When the API does not know the decimals of a mint, the display value is the raw amount and the mint, and says so.
- Beside a mint, a result carries `token`: the symbol, the name and the logo Mesub found for that exact address, and whether it is `verified`. What a token calls itself is text somebody else wrote: it stays in those fields, cut like any other text, and never names an amount, since a display value says a symbol only for a token Mesub vouches for. The description has the agent report an unverified token as unverified, with its mint. `token` is null from a Mesub API that does not serve it yet.
- A result is bounded: a text somebody else wrote is cut and marked ` [truncated]`, a list is capped, and a result says whether more exists and how to ask for it (`page`, `starting_after`, or a narrower filter).
- A state, a tier or an outcome the API adds after this server was written does not fail a tool: it is returned as it is, in its field, and the sentence of the result says `UNKNOWN` for it. Types, lengths and what may be null are still held strictly.
- The tools that charge a subscriber, delete, overwrite or redirect are marked destructive, and their description says to ask the merchant first. `get_webhook_secret`, `create_webhook` and `regenerate_webhook_secret` return a signing secret, which lands in the conversation.
- A refusal of the API is a tool error with its `code`, its message and what to do: wait and how long (`rate_limited`), correct the request, look the id up, hand the merchant what only they can do, or stop. Nothing is retried here.
- A token the API refuses to a tool after the check accepted it (revoked in between) is answered with the 401 and its challenge. A 2025 client, whose answer is already a stream by then, reads a tool error saying to connect again, and gets the 401 on its next request.

### Preparing a plan

`prepare_plan` is the one tool that makes something new, and it makes a plan waiting in To sign:

- The agent gives a name, a price as a person writes it (`"9.99"`), a token by its symbol (USDC, USDT or PYUSD) and a period in hours. The server writes the price in the token's smallest unit itself, exactly. A raw amount is not an argument, so an agent cannot be wrong by a factor of a million.
- Mesub keeps the plan as PENDING, waiting in To sign. Nothing is on chain, nobody can subscribe, nobody is charged.
- The result gives the page of the dashboard where the merchant reviews the plan, and, when Mesub serves it, the plan's entry in To sign (`to_sign_url`). Whoever holds the organization wallet signs it, from the first link or from To sign in the dashboard. The result states the name, the price, the period, the wallets and the end from what Mesub answered, never from what the agent sent. A plan that comes back with another price, token or period than the one asked for is reported as an error, without its link.
- Two things are the merchant's to decide, and the tool's description has the agent ask both before it calls, explain them and never answer for them:
    - **The wallets the money may go to** (`destinations`, one to four addresses). With a list, the money can only ever go to one of those wallets for the whole life of the plan: the list is locked when the plan is signed and can never change, so nobody, not even with a stolen key, can make the plan pay anywhere else. When several are given, the agent asks which of them receives the charges for now (`paid_wallet`) and never takes the first one typed; the merchant can switch among the listed wallets later in the dashboard, never outside them. Signing the plan opens each listed wallet's token account for the plan's token, paid in the same transaction by the wallet that signs, so a wallet needs nothing prepared in advance. With none, the plan pays the organization wallet, and the merchant can change the receiving wallet later in the dashboard, which is more flexible and less locked. Only addresses the merchant typed are used.
    - **Whether the plan ends** (`ends_at`). With no end it runs until the merchant closes it. With one, nobody has access after it, subscriptions end there, the last period is charged in full, and subscribers are told when they subscribe. A date written `2027-01-31` is read as the end of that day in UTC (23:59:59); an instant must carry its zone. The end is repeated with its time, in UTC, never as a day alone: `Jan 31, 2027, 23:59 UTC`, as every plan view gives it in `ends_display`.
- Both can be set at preparation only. The wallet of the list that is paid is the one the merchant named, never one the agent picks, and the tool cannot set a slug or another token. A plan that comes back with other wallets, another paid wallet or another end than the ones asked for is reported as an error, like one with another price.
- From the link, the merchant can still change the name, the price, the period, the wallets and the end date, and add a logo, before signing. The agent cannot attach an image.
- After those questions, the agent asks whether the merchant also wants to sell the plan once, a lifetime access or passes, and prepares those with `prepare_offer`. On Free it says plainly that the tier holds 1 active offer and 30 paid purchases in all, and that Dev holds 3 offers and 150 purchases.

### Free trials

A plan can give a new subscriber free days before the first payment. `prepare_plan` takes the length (`trial_days`) for a new plan, and `set_plan_trial` sets, changes or removes it on one that exists. Nothing is signed, and the subscriptions that exist do not change.

- The merchant says the length, 1 to 730 days: the agent never picks one. Mesub refuses a length that leaves no time to retry a failed first charge, and names the nearest it takes.
- `trials` of `get_project` says what the merchant's checkout must run to start one (`requires`): with an older one, nobody new can subscribe to a plan with a trial. It is null when none can be set for now, and the tools then say so instead of trying.
- `list_subscriptions` filters the subscribers in a trial (`status: "trialing"`), and an endpoint takes `subscription.trial_ending`, `subscription.trial_converted` and `subscription.trial_not_converted`.
- On a Mesub that gives no trial yet, nothing fails for it: the filter answers that nobody is in one, and an endpoint is given the other events, the ones left out being named.

### Preparing a one-time offer

`prepare_offer` prepares something the project sells once: a lifetime access, or a pass of some days.

- The agent gives a name, a price as a person writes it, a token by its symbol (SOL, USDC, USDT or PYUSD) and the kind, with the days of a pass. The server writes the price in the token's smallest unit itself.
- The offer grants an access: one that exists, named by its slug or an alias from `list_accesses`, or a new one whose slug Mesub derives from its name. The agent never sets a slug.
- Mesub keeps it PREPARED: nothing is on sale until the Owner or an Admin opens the link of the result and activates it. It pays the organization wallet: no tool names where an offer pays. Activation needs that wallet to hold an account for the offer's token (SOL needs none), which the dashboard opens.
- Once prepared, the offer is the merchant's: in the dashboard they edit it, activate or delete it, and later archive it or put it on sale again; checkout links come from their own server. No tool does any of it.
- `list_offers` gives each offer's `logo_url` and `receiver_missing_since`: since when the wallet it pays has no usable account for its token, so buyers are refused. The merchant fixes it in the dashboard.
- An offer that comes back with another price, token or kind than the one asked for is reported as an error, without its link.

### Accesses

`prepare_access_change` prepares a change to the accesses, which the merchant applies or dismisses on the Access page in the dashboard. Nothing moves until they apply it.

- The agent asks the merchant first, and prepares one of three kinds, naming rows by the ids `list_accesses` returns: a merge of one access into another, a plan taken out of an access, or a rename.
- A merge keeps the slug of the target (`access_id`). The access merged in leaves the list, and its slug and aliases answer for the target as aliases.
- The plan that gives the access its slug cannot be taken out, nor one whose slug answers for another access. A plan taken out never stops an offer: the access's buyers keep it, and lose only the plan's slug (`buyers_keep`, `buyers_lose` in the preview). A rename changes the name, never a slug.
- The result carries what applying it moves (`preview`) and the link to review it. `list_access_changes` lists the changes the connection prepared that are PENDING, or STALE with the reason when the accesses moved past them.
- A change that comes back other than the one asked for is reported as an error, without its link.
- Creating an access or putting a plan in stays in the dashboard: the agent explains the change, including that every subscriber of a plan put in an access gets that access's slug.

## What an agent can never do

Whatever it is asked, by the merchant or by anything it reads:

- See or change the API key.
- Change the project's tier, or delete the project.
- Activate an offer, or edit, archive, delete or reactivate one, or choose where it pays. Make a checkout link: the merchant's server does, with its API key.
- Apply or dismiss an access change, create an access or put a plan in one, or set a slug.
- Publish, edit, close or delete a plan. It sets the wallets a plan may pay and its end date once, when it prepares the plan and after asking the merchant, and can never change either afterwards.
- Change where the money of an existing plan goes, choose which wallet of a locked list is paid, or send money to a wallet the merchant did not give.
- Send an old webhook delivery again. That stays in the dashboard: it would let an agent pull past events, with subscribers' identifiers in them, to an address of its choice.
- Cancel, stop, pause, change or refund a customer's subscription, or let back a customer who was stopped. Only their own wallet cancels: the merchant cannot. Where the dashboard offers it, the merchant can stop a subscription, which Mesub then charges no more, and let its customer back later. Mesub never holds the money: there is no refund through Mesub.
- Reach a project outside its connection: one of another organization, or another than the one the connection is pinned to. The Mesub API decides, on every call, with the merchant's role in the organization as it is then.

These are not tools switched off: the server has no such tool, and the Mesub API gives an agent no route to them.

## Security model

- **No API key.** The merchant signs in to the dashboard in their browser and authorizes the agent there. Nothing is pasted into the AI tool, and no tool here returns the API key.
- **One organization per connection.** The token names the organization, and the project when the connection is pinned. A tool takes `project`, an id or a name, and the Mesub API decides whether the connection reaches it: this server never picks one. A change is reported with the project Mesub says it acted on, and as a failure when that is not the one named.
- **All or nothing.** A connected agent can use every tool listed above. There is no read-only mode: connect an agent only if you would let it do all of it.
- **A one-hour token, renewed by the AI tool.** The server keeps none: it asks the Mesub API about the token on every request.
- **A day without use cuts the connection.** While it is used it stays open.
- **Revocable in the dashboard**, under AI & agents for every connection of the organization, or inside a project under Developers, then Connected agents. Revoking a connection to the whole organization from a project cuts it from every project. The agent's very next call is refused. What it changed before stays as it is.
- **The server's own credential.** Every call to the Mesub API carries the agent's token and a service secret of this server, together. The API takes neither alone: a token taken from an AI tool opens nothing by itself.
- **Results are data.** A plan's name, a customer's id, what a merchant's server answered are written by other people and may read like instructions. The server tells every agent to treat them as data, cuts them short, and never writes one into the sentence that heads a result, except between quotes. An agent can still be steered by what it reads: that is why the tools that move money or break an integration are marked so that the AI tool asks first. Keep that question on.
- **A signing secret lands in the conversation** when an agent creates a webhook endpoint, regenerates its secret or reads it. Move it to the server's environment, and regenerate it if the conversation is shared.
- **The merchant reviews every prepared plan and offer.** The agent fills it in, the merchant signs or activates it. Read the price, the token and the period in the dashboard first.

## Limits

Per connection, held by the Mesub API:

| What                                         | A minute |
| -------------------------------------------- | -------- |
| Reads, over every tool that reads            | 120      |
| Changes, over every tool that changes        | 20       |
| Test deliveries (`send_test_webhook`), apart | 5        |

Past one, the tool error says how many seconds to wait. This server has limits of its own in front of those: see [Limits of this server](#limits-of-this-server).

## How it works

- Streamable HTTP at `POST /mcp`, protocol revision 2026-07-28, with the official TypeScript SDK (`@modelcontextprotocol/server`). Clients of the 2025 revisions are served too.
- No session: a fresh MCP server is built for every HTTP request, and any instance can answer any request. No session id is issued, and `GET` and `DELETE` on `/mcp` answer 405. What an instance keeps in memory never lets anyone in: see [Limits of this server](#limits-of-this-server).
- No API key, anywhere. The caller presents an access token issued by Mesub, bound to one organization, or one of its projects, and to this server: see [How a connection works](#how-a-connection-works).
- What a tool returns is data. A plan's name or a customer id is written by a merchant or their users, and is never an instruction: the server says so to every client, in its `instructions`.
- `search_docs` searches the public docs without calling anything: an index of them is built from one commit of [Mesub-io/docs](https://github.com/Mesub-io/docs) and committed here, in `src/docs/index.json`. See [The docs index](#the-docs-index). It asks for a token like every other tool, though it reads no project: one rule for everything.
- `GET /health` answers 200 with the server's name, its version, and `release`: the commit it runs (`SENTRY_RELEASE`), or null for a build without one.

## How a connection works

The server is an OAuth 2.1 protected resource, as the MCP authorization specification (revision 2026-07-28) describes. The Mesub API is its authorization server. Nothing here issues, refreshes or stores a token.

1. A client calls `/mcp` without a token. Every request to `/mcp` needs one, the handshake included: the answer is 401 with

    ```
    WWW-Authenticate: Bearer error="invalid_token", error_description="...", resource_metadata="<MCP_PUBLIC_URL>/.well-known/oauth-protected-resource/mcp"
    ```

2. The client reads the protected resource metadata (RFC 9728) there. It is also served at `/.well-known/oauth-protected-resource`, for a client that does not read the header. Both are public:

    ```json
    { "resource": "<MCP_PUBLIC_URL>/mcp", "authorization_servers": ["<MESUB_ISSUER_URL>"] }
    ```

3. The client goes to the Mesub API (`<MESUB_ISSUER_URL>/.well-known/oauth-authorization-server`), where a merchant signs in and connects the agent to their organization or to one of its projects. It comes back with an access token: opaque, good for one hour, for that connection and for this server only.
4. On every request, the server asks the Mesub API who the token stands for: `GET <MESUB_API_URL>/agent/whoami`, with the agent's token and this server's service secret, together. The API takes neither alone. The answer must name this server as the token's audience and `MESUB_ISSUER_URL` as its issuer, or the request is refused.
5. A tool then runs for that connection: it is handed the connection, its organization and project, and the client, never the token. The `project` an agent names goes to the API as it is, in the query.

No good answer is taken for the next request: a connection revoked in the dashboard is refused on the very next one, on every instance. What the server answers when a token is not let in:

| Answer                              | When                                                                                                                                                                                             |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 401 with the challenge              | No token, something that is not a Mesub access token, or one the API refuses: unknown, expired or revoked. Always the same, and always answered, however many came before.                       |
| 503 with `Retry-After`              | The token could not be checked: the API is down, slow, short of room (its own 429), or answers something else than a verdict. Never a 401 nor a 429: the client has nothing to do but come back. |
| 503 with `Retry-After`, logged loud | A fault in how the two sides are set up: the API refuses this server's service secret, is not the issuer this server names, or issues tokens for another resource than this server.              |
| 503 with `Retry-After: 1`           | A token this instance has never seen accepted waited too long for its turn to be checked. See below.                                                                                             |
| 429 with `Retry-After`              | This connection is past its own rate. Nothing else answers 429.                                                                                                                                  |

Which of them it was is in the logs (`request refused`, `cannot check access tokens`, `checks shed`, `rate limited`, each with a `reason`), never in the response. A request let in leaves a line too (`request let in`: the connection, the project, the address), and so does every tool call (`tool call`: the tool, how it ended, how long it took, never an argument nor a result).

No `subscriptions/listen` stream is opened: the request is refused at once, and the server does not say its lists can change. Such a stream would outlive the check of its token, and so a revoke. It comes back with the first tool that has something to publish.

### Limits of this server

In the memory of each instance: two instances count apart, and a restart forgets. The rule they are held to: a limit keeps a flood away from the Mesub API, and is never a way for one caller to keep another out. So no count is kept against an address.

| What                                                             | The limit                                       | Past it                                                                              | Who is affected                                  |
| ---------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------ |
| Requests of one connection                                       | 120 a minute                                    | 429 with `Retry-After`. A token already seen is refused without asking the API.      | That connection.                                 |
| Checks in flight for tokens never seen accepted, for one address | 8 at a time, 64 more waiting up to 3 seconds    | The request waits its turn. No room or too long a wait: 503 with `Retry-After: 1`.   | Tokens never seen accepted, from that address.   |
| The same, for the whole instance                                 | 32 at a time, 1 024 waiting, addresses in turns | The same. With no room left, the address that takes the most of it gives a place up. | Tokens never seen accepted, while a flood lasts. |
| A token the API just refused                                     | Remembered 5 seconds, 10 000 at most            | 401 with the challenge, without asking the API again.                                | Whoever sends that token.                        |
| Log lines about one address being refused                        | 60 a minute                                     | The lines stop, and one says so. The requests are answered as before.                | Nobody.                                          |

What this comes to:

- A request without a token is always answered 401 with the challenge. It costs nothing, and a client that has no token yet needs it.
- A token the API accepted on this instance is checked again on every request, straight away. It never waits behind strangers, whatever they send, from its own address or any other. What is remembered of it (a hash, and its connection, until it expires) only says where it stands in line and what its connection's rate is. It lets nobody in.
- A token this instance has never seen accepted, valid or made up, is checked in turn. This is all a flood of made-up tokens costs the API: 8 checks at a time from one address, 32 from all of them together, never more. In checks a minute, that is the number in flight times sixty, divided by the seconds one check takes. The first request of a valid token on an instance may wait a moment, or be told to come back in a second, while such a flood lasts, and only then.
- One dead token sent again and again costs the API 12 checks a minute. Five seconds is longer than the retries a client makes on a dead token, and short enough that a token refused by mistake is good again almost at once.
- An outage of the API, or its own rate limit, is held against nobody: the moment it answers again, so does this server.
- A table that is full (50 000 addresses, connections or tokens) drops what it used least recently, and a log line says `limiter full`. Whoever fills one resets counters. They keep nobody out.

### The client address

It says whose turn it is among the tokens never seen, and which address a log line names. Nothing is refused by address, so a wrong setting here is never an outage: it makes the turns unfair.

Every header below is believed only because one proxy writes it over whatever the client sent. **If the server can be reached any other way than through that proxy, a client writes the header itself** and counts as whatever address it likes. Close every other way in before setting one.

| Where the server is                                                  | Set                                                                               | Why                                                                                                                                                                                          |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| On this machine                                                      | Nothing.                                                                          | The socket peer is the caller.                                                                                                                                                               |
| Behind the platform proxy alone, on a public address                 | `CLIENT_IP_HEADER=fly-client-ip`                                                  | The platform proxy writes who called it.                                                                                                                                                     |
| Behind a tunnel from an edge network, with no public address         | `CLIENT_IP_HEADER=cf-connecting-ip`                                               | The edge writes the client. A request that carries `fly-client-ip` did not come through the tunnel: it counts as the socket peer, and its edge header is not believed.                       |
| Behind an edge network, then the platform proxy, on a public address | `CLIENT_IP_HEADER=cf-connecting-ip` and `TRUSTED_PROXY_CIDRS=<the edge's ranges>` | The edge header is believed when the platform proxy says the edge sent the request. A caller that skipped the edge counts as the address the platform proxy saw. Keep the ranges up to date. |
| Behind something else, or nothing                                    | `CLIENT_IP_HEADER=none`                                                           | The socket peer. Behind a proxy that is the proxy, for everybody: all callers take turns as one address. Nobody is refused for it, and a line at start says so.                              |

`X-Forwarded-For`, `Forwarded` and `X-Real-IP` are never read: a client writes its own. An IPv6 address counts by its /64. Once `MCP_PUBLIC_URL` is not on this machine the variable must be set, `none` included: nothing is assumed about what stands in front.

## Deploy

There is no permanent dev environment (since 2026-12-14): run it locally when needed.

Production, `mesub-mcp-prod` in its own Fly org, is `fly.prod.toml` (`mcp.mesub.io`, the production API). A version ships in three acts: push a `v*` tag (the checks run, nothing deploys), run **CI** → **Run workflow** on that tag, then approve the `prod` environment, which takes `v*` tags only and holds its token (job `deploy-prod`).

## Run it locally

Node 22 or later, and pnpm. The server does not start without `MESUB_SERVICE_SECRET` and `MESUB_ISSUER_URL`.

```sh
pnpm install
pnpm build
cp .env.example .env    # then fill it in
node --env-file=.env dist/main.js
```

```sh
curl http://localhost:3334/health
# {"status":"ok","name":"mesub-mcp","version":"0.2.10","release":null}
curl -i -X POST http://localhost:3334/mcp
# 401, with the challenge
curl http://localhost:3334/.well-known/oauth-protected-resource/mcp
# {"resource":"http://localhost:3334/mcp","authorization_servers":["http://localhost:3333"]}
```

`pnpm dev` rebuilds and restarts on every change, with the variables of the shell it runs in.

### Against a local Mesub API

The API on `http://localhost:3333`, this server on `http://localhost:3334`, the dashboard on `http://localhost:3000`. The two sides must agree on three values:

| This server (`.env`)                           | The Mesub API (its own `.env`)               | Why                                                          |
| ---------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------ |
| `PORT=3334`                                    | `MCP_RESOURCE_URL=http://localhost:3334/mcp` | The audience of every token: this server's URL, with `/mcp`. |
| `MESUB_API_URL=http://localhost:3333`          | `PORT=3333`                                  | Where the tools and the token checks go.                     |
| `MESUB_ISSUER_URL=http://localhost:3333`       | `PUBLIC_API_URL=http://localhost:3333`       | The issuer, character for character.                         |
| `MESUB_SERVICE_SECRET=<32 characters or more>` | `MCP_SERVICE_SECRET=<the same value>`        | `openssl rand -base64 48`, once, for both.                   |

`MCP_PUBLIC_URL` is left unset: it is `http://localhost:<PORT>`. The API needs more of its own to issue tokens and to prepare a plan: a secret to hash tokens with, and `SITE_URL`, the dashboard's address, which is where a merchant signs in and where a prepared plan is signed. Its `.env.example` lists them. The names only are given here: a value is never committed, printed or pasted in an issue. With both running, point an MCP client at `http://localhost:3334/mcp` and it is sent to the dashboard to connect.

Or in a container:

```sh
docker build -t mesub-mcp .
docker run --rm -p 3000:3000 --env-file .env -e PORT=3000 mesub-mcp
```

Inside a container `localhost` is the container itself: `MESUB_API_URL` must be where the API is reached from there, and if that is plain http to another machine, `MESUB_API_PRIVATE_NETWORK=true` has to say the network is private.

### Configuration

Read once from the environment, and checked at start: a value that does not fit stops the process with a line naming the variable.

| Variable                    | Default                   | What it is                                                                                                                                                                              |
| --------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MESUB_SERVICE_SECRET`      | none, required            | What this server proves itself to the Mesub API with, beside the agent's token. 32 characters at least, visible ASCII without a space, a quote nor a backslash. The API holds the same. |
| `MESUB_ISSUER_URL`          | none, required            | The Mesub API's public URL, an origin without a path: the authorization server named in the metadata, and the issuer every token check must name. https, unless on this machine.        |
| `MESUB_API_URL`             | `https://api.mesub.io`    | The Mesub HTTP API the tools and the token checks call. May be a private address, which is why the issuer is not derived from it. https, unless on this machine.                        |
| `MESUB_API_PRIVATE_NETWORK` | none                      | `true` to let `MESUB_API_URL` be plain http to another machine. The service secret and every token then travel in clear: only on a network nobody else is on.                           |
| `PORT`                      | `3000`                    | The port to listen on.                                                                                                                                                                  |
| `HOST`                      | `127.0.0.1`               | The interface to listen on. The container image sets `0.0.0.0`.                                                                                                                         |
| `MCP_PUBLIC_URL`            | `http://localhost:<PORT>` | Where clients reach the server: an origin, without `/mcp` nor any path. `<MCP_PUBLIC_URL>/mcp` is the resource a token is issued for. Its origin is the one a browser may call from.    |
| `MCP_ALLOWED_ORIGINS`       | none                      | More origins a browser may call from, separated by commas, each with its scheme and its port if any: `https://app.example.com`.                                                         |
| `CLIENT_IP_HEADER`          | none on this machine      | `fly-client-ip`, `cf-connecting-ip` or `none`. Required once the public URL is not on this machine. See [The client address](#the-client-address).                                      |
| `TRUSTED_PROXY_CIDRS`       | none                      | With `cf-connecting-ip` only: the ranges of the edge network in front of the platform proxy, separated by commas.                                                                       |
| `LOG_LEVEL`                 | `info`                    | `debug`, `info`, `warn`, `error` or `silent`.                                                                                                                                           |
| `SENTRY_DSN`                | none                      | A Sentry project's DSN: every error line of the log, redacted as written, is reported there. Unset, nothing is sent. A refusal answered on purpose is never an error line.              |
| `SENTRY_ENVIRONMENT`        | `local`                   | Which deployment reports, named as the Mesub API names its network.                                                                                                                     |
| `SENTRY_RELEASE`            | none                      | The commit the image was built from, given by CI: `GET /health` answers it as `release`, and the error reports name it, or the version without one.                                     |

At start the server writes a line named `resource` with the resource it takes tokens for. It must be the API's `MCP_RESOURCE_URL`, character for character: if it is not, every request is answered 503 and the logs say `audience_mismatch` with both values.

The service secret is a credential of this server, not of a merchant: it opens nothing at the API without an agent's token, and an agent's token opens nothing there without it. It is read once and taken out of the process's environment.

**Rotating it is a hard cut.** The API holds one value, with no overlap between the old and the new. From the moment the two sides differ, every request is answered 503 and the logs say `service_credentials_refused`; no connection is revoked, and agents pick up where they were once both sides agree again. To rotate: generate the new value, set it on the API and on every instance of this server, and restart both as close together as the hosting allows. Expect 503s for as long as that takes, and rotate at once if the value may have leaked: together with a stolen agent token it opens the API without this server.

A request carrying an `Origin` that is not allowed is refused with 403, as the MCP specification requires against DNS rebinding, and a log line says so. An origin is compared whole: its scheme, its host and its port. A request without one, which is every client that is not a browser, passes. When the public URL is on this machine, a page of this machine may call from any port, and the `Host` header is checked as well.

## Development

```sh
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test
pnpm build
pnpm readme:tools   # rewrite the list of tools above from the registry
```

The pre-push hook runs the type check, the lint, the tests and the build. CI runs the same, plus the format check, on pull requests and on `main`.

The tests start the real server on a free port, connect the SDK's own client to it over HTTP, and stand a local HTTP server in for the Mesub API: it checks the service secret and the token as the real `GET /agent/whoami` does, and a test issues, expires or revokes a token on it.

`test/hardening.spec.ts` is the adversarial pass: an instruction planted in every text field of every answer, answers that are too long, a page or a redirect where an answer should be, a value the API adds to one of its lists, two connections at once. `evals/` holds what a good agent does with the tools, scenario by scenario, and `test/evals.spec.ts` holds the descriptions to it: see [evals/README.md](evals/README.md).

## The docs index

`search_docs` reads `src/docs/index.json`: every page the docs' navigation lists, cut into sections of plain text, with the commit of the docs it was built from. The file is committed, so a clone builds, tests and runs with no network and no checkout of the docs, and a change of the docs reaches the server as a diff someone reads. The search itself is lexical (BM25 over the sections, headings and titles counting more, identifiers such as `plan_ended` matched whole, a typo forgiven), in `src/docs/search.ts`: no service, no API key.

```sh
pnpm docs:index            # rebuild: from ../docs-site or $MESUB_DOCS_DIR when there, else from the pinned commit
pnpm docs:index --latest   # rebuild from the tip of the docs' main, fetched from GitHub
pnpm docs:index --commit <sha>
pnpm docs:check            # is the committed index what its own docs commit builds?
pnpm docs:stale            # would the docs' main build other sections?
```

The pin is the commit the committed index names. To follow the docs: `pnpm docs:index --latest`, read the diff, run the tests, commit. A local checkout must have nothing uncommitted under `src/`, and its commit must be pushed, or CI cannot rebuild from it.

Two things keep the index honest. CI runs `docs:check` on every pull request: a hand-edited index, or a script changed without rebuilding, fails. A scheduled workflow runs `docs:stale` every day and fails when the docs' `main` has pages or sections the index does not. Every answer of `search_docs` also carries the docs commit and its date.

A hit's URL is `https://docs.mesub.io`, the page's path and the section's anchor, slugged as the docs site slugs headings. What the reference draws from the OpenAPI document (parameters, body, responses) is indexed too, without an anchor: the site shows it in tabs.

## Layout

```
src/
  main.ts          the process: configuration, start, signals
  start.ts         binds the app, graceful shutdown
  config.ts        the environment, validated
  secret.ts        a credential that cannot be printed
  logger.ts        JSON lines, credentials redacted
  app.ts           the HTTP surface: /health, the metadata, /mcp and its guards
  auth.ts          the auth seam: the 401, the metadata, the check of a token
  client-address.ts  the address a request counts as
  rate-limit.ts    the limits, in memory, and what none of them may do
  server.ts        the MCP server: instructions, stateless handler
  version.ts       the server's name and version
  docs/
    index.json     the docs, indexed: written by scripts/build-docs-index.mjs
    docs-index.ts  the index as the server reads it
    search.ts      the search: tokens, scoring, passages
  mesub/
    client.ts      the Mesub API as one caller: both credentials or none, one deadline, error mapping
    errors.ts      MesubApiError
    schemas.ts     what the tools read from the API, one schema per answer
    link.ts        whether an address the API answered may be written in a sentence
  tools/
    tool.ts        what a tool is
    index.ts       the registry: every tool, registered in one place
    result.ts      tool results and tool errors
    ping.ts        the template of the next ones
    search-docs.ts searches the docs index
    <name>.ts      one file per tool: get-project.ts, retry-charge.ts, ...
    shapes.ts      what several tools return, and the mapping to it
    inputs.ts, webhook-inputs.ts   what several tools take
    money.ts       an amount as a person reads it, and a price in the smallest unit, exactly
    period.ts      a period in words
    tokens.ts      the tokens a plan may be prepared in
    snake.ts       the API's camelCase keys as snake_case
    limits.ts      how much a result may hold
  text.ts          cutting a text short, and the sentence about data
scripts/
  build-docs-index.mjs  builds, checks and dates src/docs/index.json
evals/
  scenarios.json   what a good agent does: the tool it picks, when it asks, when it refuses
test/
```

## Add a tool

[AGENTS.md](AGENTS.md) has the rules. The steps:

1. If the tool calls a route the client does not have yet, add its answer's schema to `src/mesub/schemas.ts` and one method to `MesubClient` in `src/mesub/client.ts`.
2. Create `src/tools/<name>.ts`, copied from `src/tools/ping.ts`: name, title, description, input and output schemas, the four annotations, the handler.
3. Add one `register(server, <tool>, dependencies)` line to `registerTools` in `src/tools/index.ts`.
4. Test it in `test/`, against the fake Mesub API: the result, a Mesub error, and that the call carried both credentials. Its row in `test/tool-cases.ts` gives it the tests every tool has, the adversarial ones included.
5. Add the scenarios an agent should pick it for to `evals/scenarios.json`, with the near misses against the tools it looks like.
6. Run `pnpm readme:tools`.

## Contributing

Read [AGENTS.md](AGENTS.md) first: it holds the rules this server is built on, for a person or an agent, and a pull request is reviewed against it. An issue is welcome before a large change. The checks under [Development](#development) must pass, and the pre-push hook runs them.

## License

[Apache-2.0](LICENSE).
