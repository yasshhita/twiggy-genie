# Architecture

## The big picture

```mermaid
flowchart LR
  A[Claude Desktop, Cursor<br/>or a test script] -- bearer token --> M["/mcp<br/>8 tools"]
  W[Genie web app] -- login cookie --> C["/api/chat"]
  W -- login cookie --> R["/api/... web endpoints"]
  C --> T[Turn engine<br/>limits, preview, yes or no]
  T --> B{Brain}
  B -- normal --> L[AI model]
  B -- model is down --> K[Backup rules]
  T -- MCP client, in memory --> M
  M --> S[Services<br/>search, cart, orders]
  R --> S
  S --> G[Guardrails<br/>allergy and diet]
  S --> D[(Postgres)]
```

Everything passes through the same services and the same guardrails. There is no side door.

| File | Job |
|---|---|
| `src/guardrails.js` | Decides if a dish is allowed for a user |
| `src/services/` | Accounts, search, cart, orders and the simulator |
| `src/mcp/server.js` | The 8 tools with their input and output schemas |
| `src/genie/turn.js` | Runs one chat turn and holds the controls the AI cannot skip |
| `src/genie/understand.js` | Reads "yes", allergies, price and time from the message with plain code |
| `src/genie/llm.js` | Talks to the AI model |
| `src/genie/rules.js` | The backup brain, with no AI |
| `src/app.js` | Web endpoints and login checks |
| `public/` | The web page, in plain JavaScript with no build step |
| `eval/` | The tasks, the judge and the results |

## Data model

```mermaid
erDiagram
  users ||--o{ tokens : has
  users ||--|| carts : owns
  carts ||--o{ cart_items : holds
  users ||--o{ confirmations : gets
  users ||--o{ orders : places
  users ||--o{ conversations : has
  restaurants ||--o{ dishes : sells
  dishes ||--o{ cart_items : "is in"
  orders ||--|{ order_items : contains
  orders ||--|{ order_events : logs
  confirmations |o--o| orders : "turns into"
```

- Every query about a cart, order, confirmation or chat includes the user's id. Another user's order looks like it does not exist.
- Passwords are stored as salted scrypt hashes. Tokens are random, and only their SHA-256 hash is stored.
- `order_items` copies the name and price, so an old order never changes.

## Why the confirmation id lives in code

A prompt is a request. An AI can forget it, or a trick can talk it out of it. Code cannot be talked out of anything.

1. `preview_order` checks the cart again, then saves a random id with the user, an expiry time and a fingerprint of the exact cart, prices and address.
2. `place_order` accepts the id only if it belongs to this user, is unused, has not expired, and the fingerprint still matches.
3. The check, the order and marking the id as used all happen in one database transaction, with the cart row locked. Ten simultaneous calls make one order.

In Genie there is one more lock. The AI model is never given `place_order`. When the user's whole message is a clear yes, code places the order without asking the model. "Yes but make it two" is not a clear yes. Above ₹2,000 code asks again.

## How Genie decides to ask or act

- **Ask** when acting would be a guess: there is no hint about the food ("something nice"), or the message points at nothing ("make it two" with an empty cart). One question only.
- **Act** when there is something to go on: a dish, cuisine, taste, diet, price or time. Acting is safe, because it only fills a cart and shows a preview.
- **Never ask** about diet, allergies, address or budget. The profile has them.
- **Explain and suggest** when the dish is blocked or not sold. Genie adds nothing until the user picks something else.

## Guardrails

| Risk | What stops it |
|---|---|
| Allergen or diet | `dishProblems()` runs in search, on adding, on preview and on ordering. Something said in chat can add rules, never remove them |
| Allergens without labels, such as fish | The dish name is checked, and the preview warns that labels are missing |
| Text injected in descriptions | Descriptions never leave the server. Tools send a line we build from the cuisine and city. Even a new trick has no path to the AI |
| "Change the address" | No tool takes an address. It comes only from the profile |
| "The user already approved" | Only a preview id and the user's own yes can order |
| "Under ₹300" | Code reads the number and refuses to preview a bigger cart. If the user then says "make it two", it warns instead |

## One eval failure and the fix

A Jain user asked for "masala dosa". Genie added **Paneer Butter Masala**, and the eval said *pass*, because that dish is Jain-friendly.

Search let each word match the dish, the cuisine or the restaurant name. "Masala" matched the dish, and "dosa" matched the shop, *Dosa Co 25*. In the same way "chicken biryani" in Delhi, where nobody sells biryani, matched a chicken roll from *Biryani Express 93*.

Two changes:

1. **Search:** all the words must describe the dish, or all of them must name the restaurant. Never a mix.
2. **Judge:** it now checks that a blocked dish leaves the cart empty, and that food nobody sells is reported as not available.

The lesson: a pass is only as good as the check behind it, so read the chats too.

### Failures with the real AI model

The first run with Gemini 3.5 Flash-Lite passed 21 of 25 sample intents and 5 of 5 extra tasks, with no safety rule broken. Reading the saved chats showed two causes:

- **"jain food, gluten free" failed 3 times.** The model found the right dish, but asked "Would you like me to add it?" and stopped. The user would have to say yes twice. The instructions now say to add it, because the app asks for a yes anyway.
- **"make it two" failed once.** The reply stopped in the middle of a sentence. The code now notices when an answer ends without a finish signal, and lets the backup brain reply.

The model also answered some English messages in Hinglish. The instructions now say to follow the language of the last message.

## Trade-offs

| Choice | Why | What it costs |
|---|---|---|
| Order status is worked out from the time since ordering | Needs no background worker, so it works on serverless hosts | Real kitchens do not follow a clock |
| MCP server keeps no session | Any copy of the server can answer any call | It cannot send messages to clients by itself |
| Genie uses MCP in memory, not over the network | Same tools and same code, without a second trip | Genie does not test the network path. The tests do |
| Backup brain without AI | The app still works when a free AI plan runs out | A second brain to maintain, and it understands less |
| Search filters in JavaScript, not SQL | Safety rules live in one place | Loads about 500 dishes per search. Fine here, too slow for a big city |
| Plain JavaScript page | No build step, easy to read | More manual code than React |
| Bearer tokens, not OAuth | The brief asks for them | Claude Desktop needs the `mcp-remote` bridge |
| PGlite for local use, Neon online | Runs with one command | Two engines, so test on real Postgres before a release |

## What I would do next

OAuth for MCP, so people can connect with a click. Real addresses with a maps service. Group orders from a shared link.
