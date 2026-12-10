# Frontier Market Analytics desktop plugin

This read-only native Hermes Desktop plugin stays bound to an explicitly chosen
registered gateway, independently of the active chat gateway. It uses a fixed
GET-only native Desktop adapter with an explicit connection ID and routing
profile `default`; Desktop manages authentication. The reviewed Hermes 0.23.6
`ctx.rest` interface cannot independently pin a gateway; see
[ADR 0023](../../../docs/decisions/0023-designated-market-analytics-gateway.md).
In lake mode it reads retained daily data on open or
reload through a separate bounded lake reader; in snapshot mode it reads an
explicitly published export. Neither mode contacts a provider or publishes
data during browsing. All authorized gateway users share the view. Synthetic
data is labeled synthetic; no fallback data is generated.

Open **Market Lake analytics** and choose **Market data gateway** once. Only
its connection ID is remembered in local plugin storage, not its address or
credentials. Switching chats does not change it. Reload revalidates the
registered choice; a missing/offline gateway fails visibly without using
loopback or Desktop's primary gateway. Missing native routing/registry support
also fails visibly. Explicitly changing the plugin's gateway clears old data.

Running ingestion and connecting Desktop are not sufficient: the chosen remote
needs the analytics gateway API enabled, `FRONTIER_MARKET_ANALYTICS_MODE=lake`,
and the separate private `market-lake-reader` attached to its actual ingestion
volume. See the [runbook](../../../docs/market-analytics-desktop.md).
The dropdown lists supported instruments with retained daily bars, not the
configured ingestion universe. Current lake bounds include 100 instruments,
750 expected sessions per instrument and 128 input partitions; excess or
ambiguous data fails rather than being silently truncated.

Build with Node 18 or later:

```powershell
Set-Location hermes\desktop-plugins\frontier-market-analytics
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm test
```

For a bot-reviewed PR, inspect the scoped source diff against the ticket and
run the focused Node tests and exact-head bundle comparison. For styling
changes, check the shared style and each affected control in source. Passing
this review requires no screenshots or access to a running Hermes Desktop.
See the [independent review workflow](../../../docs/engineering-runtime.md#collect-and-verify-review-evidence).

For the optional synthetic browser test, install the separately pinned spike
test dependencies using its README, set `SPIKE_BROWSER` to a local Chromium
executable, then run `node --test tests\desktop\market-analytics-browser.test.mjs`
from the repository root. It does not launch Hermes Desktop.

Only `plugin.js` is the runtime code artifact. The build bundles
`klinecharts@9.8.12`, while the Hermes SDK and React imports remain external.
The accompanying `NOTICE` and `LICENSES` directory contain the applicable
third-party notices and licenses and must accompany distributions. No CDN,
remote assets, or runtime dependency download is used. The chart uses UTC
midnight as a display coordinate for each exchange session date; the table
preserves the authoritative decimal strings and indicator unavailability
reasons. Chart floating-point coordinates are approximate; values that do not
round-trip through a JavaScript number at scale 10 with half-even rounding are
not drawn, and the exact table remains available with a conversion warning.

This repository build is not an installation or activation. It requires the
separately enabled authenticated gateway reader and, depending on mode, a
valid publication or a configured lake reader. A profile label is not an
authorization boundary. Separately scoped runtime acceptance covers native
integration, accessibility, effective CSP and measured performance on the
target installation.
