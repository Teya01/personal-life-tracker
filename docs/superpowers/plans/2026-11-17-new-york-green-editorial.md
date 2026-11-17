# New York Green Editorial Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans inline. Steps use checkboxes. Scope: selected visual refinement of completed Task 12 only.

**Goal:** Apply the user's selected first NYC collage composition in sage/forest green to the existing tracker.
**Architecture:** Existing React/Vite PWA and sync/domain stay in place. Shared styles/navigation/masthead, decorative local raster cover and self-hosted font; actual Today rows/forms stay interactive. No new backend.
**Tech Stack:** Existing React19/TypeScript7/Vite8; native CSS, bundled PNG/WOFF2, existing Playwright.
**Spec:** ../specs/2026-11-17-new-york-green-editorial-design.md; ../../../openspec/changes/personal-life-tracker/specs/planner-experience/spec.md

## Global Constraints
- No API keys, paid tariffs, new cloud resources, dependency upgrades, publishing or Task 13 work.
- Retain all12 sections, Novosibirsk actual dates/time, focus/keyboard, contrast4.5:1 ordinary and3:1 large text,390/320px and200% reflow, reduced-motion/forced-colors and offline.
- The selected mock's events are fictional; no schedule facts or family status invented by decoration.

## Review Focus
- Long Cyrillic masthead/headings at200% on320px must wrap rather than clip; existing expanded accessibility flow.
- All12 destinations remain reachable with native keyboard/select, and active route/focus remains meaningful; existing accessibility flow plus header reachability assertion.
- Decorative image failure/slow font never hides times or blocks work; real empty/current agenda and fallback font retained, inspect network failure/screenshot.
- New cover/fonts must be precached and update with content-hashed build; production-PWA test plus shell-manifest assertion.
- Closest action/family/time stay derived from actual plan; no illustrative fixed times imported, existing planning regression.

## Task 1: Apply selected visual refinement
**Files:** Modify src/styles/{tokens,global,app}.css, src/app/{App,Navigation,Workspace}.tsx, src/features/planner/Today.tsx, public/manifest.webmanifest,index.html; Create src/app/EditorialCover.tsx,src/assets/editorial/*,src/assets/fonts/*; Modify tests/e2e/{accessibility,pwa}.spec.ts as needed for meaningful asset/offline proof; update OpenSpec/protocol.
**Interfaces:** Navigation current/onSelect and Today domain props remain compatible; EditorialCover has no props/state or interaction. Vite URLs bundle decorative assets; no entity/schema change.
- [x] Pin visual target and plan, update OpenSpec style requirement with user's selection.
- [x] Extend existing browser proof for cover loading/offline assets and top navigation; observe meaningful RED before implementation.
- [x] Add generated cover/free font with provenance; update green tokens/masthead/horizontal navigation and Today editorial layout while keeping existing actions.
- [x] Run accessibility flow (all12/contrast/200%/320px/390px/keyboard), relevant planning/general E2E, typecheck, production build/PWA and strict OpenSpec. Inspect reference against desktop/phone screenshots.
- [x] One fresh scoped review, one repair pass if required, then commit and record verification/limitations. Preserve local preview; no cloud/native Safari acceptance claim from Chromium.

План выполнен inline. 235/235,6 E2E,финальный accessibility26.4с и production-PWA4.5с; TypeScript/OpenSpec/diffcheck PASS. Одно независимое ревью,один проход исправлений; парные визуальные снимки сохранены. Детали/решения: ../../verification/2026-11-17-new-york-green-editorial.md.
