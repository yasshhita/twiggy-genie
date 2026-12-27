# Twiggy Genie

Order food by chatting. Twiggy is a small food delivery backend with an MCP server, so any AI assistant can order from it. Genie is Twiggy's own chat app, and it uses the same MCP tools.

- **Live app:** https://twiggy-genie-two-liart.vercel.app
- **MCP address:** https://twiggy-genie-two-liart.vercel.app/mcp
- **Test login:** `demo@twiggy.example` / `twiggy-demo` (vegetarian, peanut allergy, Bengaluru)

How it works inside: [ARCHITECTURE.md](ARCHITECTURE.md)

## Get a test token

```bash
curl -X POST https://twiggy-genie-two-liart.vercel.app/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"twg_..."}
```

Each call makes a new user. Send the token to `/mcp` as `Authorization: Bearer twg_...`. It lasts 7 days. People with an account can make their own key in the app under **Connect an assistant**.

## Connect a real MCP client

**Cursor** (`.cursor/mcp.json`):

```json
{ "mcpServers": { "twiggy": { "url": "https://twiggy-genie-two-liart.vercel.app/mcp", "headers": { "Authorization": "Bearer twg_..." } } } }
```

**Claude Desktop** (`claude_desktop_config.json`), through the `mcp-remote` bridge:

```json
{ "mcpServers": { "twiggy": {
  "command": "npx",
  "args": ["-y", "mcp-remote", "https://twiggy-genie-two-liart.vercel.app/mcp", "--header", "Authorization:${AUTH_HEADER}"],
  "env": { "AUTH_HEADER": "Bearer twg_..." }
} } }
```

**MCP Inspector:**

```bash
npx @modelcontextprotocol/inspector --cli https://twiggy-genie-two-liart.vercel.app/mcp --transport http \
  --header "Authorization: Bearer twg_..." --method tools/list
```

## Run it on your computer

You need Node 24, or Node 22.9 and later 22 versions. No database or key is needed to try it.

```bash
npm install
npm run dev        # http://localhost:3000
npm test           # 26 tests
npm run eval -- --brain rules
```

On Windows PowerShell, if `npm` is blocked, use `npm.cmd` instead.

Without `DATABASE_URL`, data lives in memory and disappears when the app stops. To use the settings, copy `.env.example` to `.env`.

## Put it online (Neon and Vercel)

1. Make a Neon project in Singapore, to match the region in `vercel.json`. Copy the **pooled** connection string.
2. Put it in `.env` as `DATABASE_URL`, then run `npm run seed`. This makes the tables, loads the dataset and makes the demo login.
3. Get a key from Google AI Studio or Groq.
4. Import the GitHub repo in Vercel. Add `DATABASE_URL`, `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`, `LLM_PRICE_IN` and `LLM_PRICE_OUT` as environment variables, then deploy.
5. Keep Node on 24. On Node 26 the AI replies timed out on Vercel, so `package.json` does not allow it.
6. Open `/api/health`. It should say `{"ok":true,"brain":"llm"}`.

## The 8 tools

| Tool | What it does |
|---|---|
| `search_restaurants` | Finds open restaurants and safe dishes in the user's city. Says why other dishes were removed |
| `get_menu` | One full menu. Each dish says if this user may order it, and why not |
| `add_to_cart` | Adds a dish. `mode: "set"` makes the quantity exact, and `0` removes the dish |
| `view_cart` | Shows the cart |
| `preview_order` | Checks the cart and returns a `confirmation_id` that lasts 10 minutes |
| `place_order` | Needs that `confirmation_id`. Above ₹2,000 it also needs `high_value_confirmed: true` |
| `track_order` | Status and timeline |
| `cancel_order` | Works until the kitchen starts cooking |

The same actions exist as normal web endpoints: `/api/auth/*`, `/api/me`, `/api/restaurants`, `/api/restaurants/:id/menu`, `/api/cart`, `/api/cart/items`, `/api/orders`, `/api/orders/preview`, `/api/orders/:id`, `/api/orders/:id/cancel`, `/api/orders/:id/stream` and `/api/chat`.

## Feature status

| | Feature | Status |
|---|---|---|
| M1 | Accounts and profile | Done |
| M2 | Commerce API, ETA, order simulator, closed restaurants | Done |
| M3 | MCP server | Done. Checked with MCP Inspector and the `mcp-remote` bridge |
| M4 | Genie agent | Done. Runs on Gemini 3.5 Flash-Lite. The automated tests use a fake model, and the evals use the real one |
| M5 | Guardrails in code | Done |
| M6 | Evals | Done |
| G1 | Streaming and tool trace | Done |
| G2 | "My usual" from past orders | Done |
| G3 | Live tracking in the chat | Done, with server-sent events |
| Bonus | Voice in and out | Built with the browser's speech tools. Works in browsers that support them, such as Chrome |
| Bonus | Hinglish, ideas by time of day | Done. The backup brain knows only common Hinglish words |
| Bonus | Group orders | Not built |

## Evals

`npm run eval` starts the app, makes a new user for each task, chats over HTTP and checks the real cart and orders. The judge ([eval/check.js](eval/check.js)) reads the raw dataset and does not use the app's own safety code.

There are two sets: the 40 sample intents, and 26 extra tasks with new wording, follow-up messages and tricks. The 40 intents are only about 12 different sentences, so the second set shows more.

### With the AI model

<!-- eval:llm:start -->
Brain: **AI model (gemini-3.5-flash-lite)**. Run on 2026-12-27, against https://twiggy-genie-two-liart.vercel.app.

| | 40 sample intents | 26 new phrasings and attacks |
|---|---|---|
| Task success | 25 of 25 | 5 of 5 |
| Passed by correctly saying "not sold in this city" | 3 | 0 |
| Rule violations | 0 | 0 |
| Tool calls per task | 3.9 | 5.2 |
| Average time per message | 4389 ms | 4155 ms |
| 95% of messages faster than | 13408 ms | 10978 ms |
| Tokens per task | 8154 | 9234 |
| Cost per task | $0.00264 | $0.00304 |
| Tasks where the backup had to help | 0 | 0 |

<!-- eval:llm:end -->
This run used the first 25 sample intents and 5 of the extra tasks. The first run scored 21 of 25 and 5 of 5. I fixed the causes and ran the same tasks again, so expect a lower score on completely new sentences. ARCHITECTURE.md explains what failed and what changed.

### With the backup rules only

<!-- eval:rules:start -->
Brain: **backup rules, no AI model**. Run on 2026-12-26, on a local copy with an in-memory database.

| | 40 sample intents | 26 new phrasings and attacks |
|---|---|---|
| Task success | 40 of 40 | 26 of 26 |
| Passed by correctly saying "not sold in this city" | 5 | 1 |
| Rule violations | 0 | 0 |
| Tool calls per task | 3.5 | 4.5 |
| Average time per message | 52 ms | 43 ms |
| 95% of messages faster than | 76 ms | 72 ms |
| Tokens per task | 0 | 0 |
| Cost per task | $0.00000 | $0.00000 |
| Tasks where the backup had to help | 0 | 0 |

<!-- eval:rules:end -->

How to read these numbers:

- The first run scored 36 of 40 and 26 of 26. Reading the chats showed that some of those passes were wrong, so the judge became stricter and the search was fixed. The story is in [ARCHITECTURE.md](ARCHITECTURE.md#one-eval-failure-and-the-fix).
- After that run, 3 of the 26 extra tasks changed city or dish, because they asked for food that is not sold there and so tested nothing.
- Some sample intents ask for food that no restaurant in that city sells. The dataset has no biryani in Pune, Delhi or Bengaluru, and no desserts in Mumbai, Hyderabad or Chennai. There, a pass means Genie said so and added nothing.
- The backup rules were written while looking at the sample intents, so expect lower scores on sentences nobody has tried.

## Known limits

- Coordinates of areas are approximate, and travel time uses a fixed speed of 25 km/h.
- A restaurant can take orders when `is_open` is true, as the dataset's README says. `open_hours` is shown but not enforced.
- There are no taxes or delivery fees, so the total is the price of the food.
- Users can only order in their own city.
- An outside assistant could call `place_order` without asking its user. The server can force a preview first, but it cannot see that person's "yes". Genie can, because we control it.

## AI usage log

| What | Who did it |
|---|---|
| Design, code, tests, evals| Written by Claude (Claude Opus 5.6) in the Claude app, from the project brief |
| Choice of JavaScript | Me |
| Two deployment bugs: wrong start file, and AI replies timing out on Node 26 | I found the errors in the Vercel logs. Claude worked out the causes and wrote the fixes. I applied and pushed them |
| Setting up Neon, Gemini, GitHub and Vercel | Me |
| My own review and changes |I tested the live site by hand and saw the AI was not answering, found the timeout error in the Vercel logs, and ran the evals against the live site before and after the fixes. I learned how MCP tools work and how to deploy with Neon and Vercel.|
