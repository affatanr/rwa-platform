# Approved RWAbit design system

## Brand lock
Name exactly RWAbit. Approved minimalist orange rabbit with white ascending price chart, wordmark RWA in dark/white and bit orange. Use the provided vector files `public/brand/rwabit-logo-light.svg`, `rwabit-logo-dark.svg`, `rwabit-mark.svg`, and compact horizontal variants. The original stacked concept is preserved; horizontal versions use the same rabbit/chart silhouette for header fit. Do not replace with emoji, other rabbit drawing, or new generated mark. Tagline optional “Follow the spread.” (not a large hero). Favicon uses mark. CoinGecko attribution independent from brand; no implication of official affiliation.

## Visual tokens
Light: surface #FFFFFF, background #F8FAFC, text #17212E, muted #64748B, border #E5E7EB. Dark: background #0D1117, surface #171C25, text #F9FAFB, muted #94A3B8, border #2B3441. Brand #F97316, positive #16A34A, negative #DC2626, chart secondary #6366F1. Use accessible darker orange (#C2410C) for small text on white and appropriate high-contrast button foreground (dark text or darker orange background with white), brighter positive/negative on dark where needed. Orange for active tabs, selected controls, primary actions, watchlist and branding, not profit. Neutral grays for structural elements. No gradients, glass, huge shadows, giant landing hero, decorative noise. Use consistent 4/8px spacing, subtle borders, radius 6–10px. Compact professional Inter or system sans; tabular-nums for prices, 13–14px table body, 12px muted metadata, 24–28px section headings. Do not use logos as only labels.

## Layout
Desktop max content width ~1440px, centered, responsive 24px horizontal padding (mobile 12–16). Header horizontal rabbit + RWAbit, Overview, Assets, Watchlist, Portfolio; right theme toggle and optional Connect Wallet. Main scanner title and understated description, compact four metric cards in a row (2x2 narrow). Three tabs with orange active indicator: Exchange Arbitrage / Cross-Issuer / TradFi vs DeFi. Search and Filters, Columns controls, current coverage/time, sortable table. Keep first viewport useful: table above fold, compact cards, no hero. Light and dark use same hierarchy. Show skeletons without fake market numbers.

## Pair column (approved correction)
One column only, header `Pair / Route` (or `Pair`), no lower/higher columns. Each line includes venue logo, name, small CEX/DEX badge, token/quote and aligned USD price; use two stacked lines with discreet arrow or Buy/Sell hints (indicative lower/higher, never executable guarantee). On mobile collapse metadata but keep both venue and price visible. Concept (illustrative only):
```
★  NVDAx | [logo] Raydium · DEX  NVDAx/USDC   $175.24 | +2.84% | 18m | $284K | ...
         | [logo] Kraken  · CEX  NVDAx/USD    $180.21 |        |     |       |
```
Other columns: gross/reference, estimated net (dash without assumptions), duration, weaker volume, directional depth/clearly labelled liquidity, updated/status, trend sparkline, details. Sort headers, right-align numeric columns, stable layout, subtle hover, star orange. Make entire row accessible via details link, never nested interactive links. Table may scroll horizontally on small screens; controls stay within viewport. Keep pair column wide enough (~280–340px desktop). Distinct issuer names and token symbols in Cross-Issuer; stock quote vs token leg and signed premium in TradFi.

## Hierarchical venue filter (approved correction)
Popover or side drawer, searchable list with expandable groups and real tri-state checkbox. Parent controls descendants, chevron only expands. Example:
```
Trading venues                    Reset
▾ [−] CEX                         2/3
    [✓] Kraken
    [ ] Other supported CEX
    [✓] Third supported CEX
▾ [✓] DEX                         2/2
    [✓] Raydium
    [✓] Orca
```
Names here illustrative; actual list from discovered eligible markets. Accessible keyboard navigation, mixed state announced, independent group expansion; filtering removes routes with disabled leg, no upstream network fetch. Additional controls under separate sections: issuer, min spread, min volume, min depth, age, duration, status, watch-only. Filters reset and selection counts. Persist per mode. Broker group when phase 2 active. Column picker separate. No commission database/futures controls.

## Detail pages
Opportunity detail: breadcrumb/back, asset identity and star/share; two cards side-by-side with venue/price/metrics and orange external trade links, responsive stack. Summary metrics then synchronized dual price chart (orange vs indigo) and spread chart (green or signed neutral/negative). Range 1H/24H/7D, time/units/tooltip/legend, show gaps. History metrics and source timestamps. Optional user cost calculator same token only. No false green verified badge. Asset detail resembles CoinGecko coin page: header, aggregate tokenized chart, issuer and mint list, spot market list, opportunities. Watchlist uses scanner/asset table patterns. Portfolio: optional wallet, total indicative value, table of holdings including `Highest price on` venue and adjacent price, age/quality; no route to unrelated issuer, no permissions/signature. Empty disconnected page with explanation, connect button. Theme/filter/watchlist local preferences.

## UI quality workflow
Use frontend-design skill to implement the approved restrained style, not override branding. Use React best practices, web design guidelines and shadcn skill where relevant. Use Playwright MCP/browser or local Playwright for visual inspection at 1440x900, 1024 and 390 widths, both themes. Verify keyboard focus, contrast, chart sizing, filters and loading/error/empty states. Use real data if enabled, otherwise explicit unavailable; demo fixtures only behind explicit non-production demo. Include CoinGecko attribution, Solana labels and data-basis notes. References: CoinGecko RWA/markets for design; Uainvest arbitrage for route column/links/filters only, not futures funding or copied visual branding.
