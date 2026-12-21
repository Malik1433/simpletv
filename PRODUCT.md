# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- Primary: Stremio, Nuvio, Omni, Vidi, and Chillio users who already use a debrid service (Real-Debrid, TorBox, AllDebrid, Premiumize, Debrid-Link) and want clean, reliable, filtered streams.
- Future commercial users: Paying subscribers purchasing access via Debridio-style subscription plans (account + API key model, planned for a later phase).

## Product Purpose

A web-based addon configuration portal and debrid stream resolver hosted on `addon.tvonnet.xyz`. It finds movie and series torrents from public indexes, filters and ranks them by resolution, quality, size, cache state, and language, and resolves direct HTTPS streams through the user's debrid provider.

## Positioning

A reliable, self-owned Debridio alternative under the TVonNet ecosystem (`addon.tvonnet.xyz`), designed to evolve from a stateless/encrypted-config addon into a subscription-based multi-addon platform.

## Operating Context

- Users open `https://addon.tvonnet.xyz/configure` on desktop or mobile browsers to configure settings and click **Install** (`stremio://`), **Copy Install URL**, or **Copy Chillio URL**.
- Stremio and compatible clients fetch `/<config>/manifest.json`, `/<config>/stream/:type/:id.json`, and `/resolve/:config/:hash`.
- Supporting pages: **Configure**, **Install guide**, and **FAQ**.

## Capabilities and Constraints

- Supported debrid providers: Real-Debrid, AllDebrid, Premiumize, TorBox, Debrid-Link (plus backup debrid accounts).
- Live cache-status icons (`⚡` / `⏳`) are shown only for providers with a working cache-check API (TorBox, Premiumize); others remain unmarked.
- Filters & presets: One-tap presets (Hindi, Urdu, Instant, Best, Data saver), simple/advanced modes, Disable Uncached Content, Maximum Size (GB), Max Return Per Quality, Exclude Quality, drag-and-reorder Resolutions priority, Preferred Languages, and custom stream templates.
- Undecided / future scope: Paid subscription billing, user accounts, and Debridio-style API key issuance.
- Domain constraint: `tvonnet.xyz` root domain is already in use for another service; this product lives on the `addon.tvonnet.xyz` subdomain.

## Brand Commitments

- Brand name: `DebridCore`
- Domain: `addon.tvonnet.xyz`
- Existing logo asset: `web/public/logo.svg`

## Evidence on Hand

- Live production deployment at `https://addon.tvonnet.xyz` (`server/` Express + `web/` React Vite).
- No real customer testimonials, pricing tiers, or subscriber metrics exist yet (do not fabricate).

## Product Principles

1. Zero-friction path from debrid API key to Stremio installation.
2. Honest stream metadata — never claim a release is cached when the provider cannot verify it.
3. Preserve Configure, Install guide, and FAQ clarity across desktop and mobile.
4. Keep configuration portable so future account/API-key auth can wrap the same core resolver.
