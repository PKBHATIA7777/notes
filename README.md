# Notepad — Free Online Notepad

> A fast, free online notepad. Start typing instantly — no sign-in needed.
> Modelled on [hypernotepad.com](https://hypernotepad.com) with extra features (images, tables, task lists) all free.

---

## Stack

| Layer | Technology |
|---|---|
| Frontend + API | Next.js 15.5 (App Router, TypeScript) · Vercel (region `bom1`) |
| Editor | Tiptap 3.35 · backed by Yjs 13.6 |
| Database / Auth | Supabase (free tier, region Mumbai `ap-south-1`) *(Step 2)* |
| Rate limiting | Upstash Redis (free tier) *(Step 2)* |
| Bot protection | Cloudflare Turnstile *(Step 7)* |

---

## Running locally

### Prerequisites
- Node.js ≥ 20
- npm ≥ 10

### Step 1 (this step — no backend needed)

```bash
# 1. Install dependencies
npm install

# 2. Start dev server
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). You'll see the editor immediately — start typing.

**Other useful commands:**

```bash
npm run build      # Production build (must pass before each step)
npm run lint       # ESLint check
npm run typecheck  # TypeScript check only
npm run format     # Prettier (formats + sorts Tailwind classes)
```

---

## Environment variables

Copy `.env.example` to `.env.local` and fill in values when each step requires them.

```bash
cp .env.example .env.local
```

> **Never commit `.env.local`** — it is in `.gitignore`.

No env vars are needed for Step 1.

---

## Project layout

```
/
  PLAN.md                     # Full project plan
  README.md                   # This file (kept up to date each step)
  .env.example                # All env vars documented (never commit .env.local)
  next.config.js              # Security headers scaffold
  tailwind.config.ts
  postcss.config.js
  tsconfig.json
  eslint.config.mjs
  .prettierrc.json

  src/
    app/
      layout.tsx              # Root layout (font, ThemeScript)
      page.tsx                # Home page = editor
      globals.css             # Tailwind + editor styles
      error.tsx               # Generic error boundary
      not-found.tsx           # Generic 404

    components/
      ThemeScript.tsx         # Inline script — no flash of wrong theme
      ThemeToggle.tsx         # Light / dark / system toggle
      editor/
        NoteEditor.tsx        # Main editor component (Tiptap + Yjs + IndexedDB)
        Toolbar.tsx           # Formatting toolbar (all formatting options)
        SlashMenu.tsx         # "/" slash command menu (Notion-style)
        extensions.ts         # All Tiptap extensions in one place

    config/
      limits.ts               # ALL tuneable limits in one constant (Plan §2)

    lib/
      local-db.ts             # IndexedDB helpers (local persistence)
      theme.ts                # Theme read/write helpers
```

---

## What was built in Step 1

- **Next.js 15 + TypeScript + Tailwind 3** project scaffolded from scratch (working around `create-next-app` refusing the dir because `PLAN.md` already existed).
- **Tiptap 3.35** rich editor with every formatting option from the Plan:
  - Headings H1–H3, bold, italic, underline, strikethrough
  - Inline code mark, code block with **syntax highlighting** (10 languages via lowlight + highlight.js)
  - Bullet list, numbered list, **task list** (checkboxes)
  - Blockquote, horizontal rule, links (safe — `noopener noreferrer`, blocks `javascript:`/`data:`)
  - **Highlight**, **Tables** (resizable, 3×3 on insert)
  - Undo / redo (Tiptap 3 `undoRedo` extension)
- **Toolbar** — all formatting, clean, mobile-friendly.
- **Slash menu** — type `/` to insert any block (Notion-style).
- **Light / dark / system** theme toggle with no flash-of-wrong-theme (inline script in `<head>`).
- **Local persistence** via IndexedDB — Yjs state is debounce-saved on every keystroke; refresh keeps your text.
- **Fully responsive** — no horizontal scroll on small screens; prose constrained to `max-w-3xl`.
- **Security headers scaffold** in `next.config.js` (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `X-Robots-Tag: noindex`).
- `src/config/limits.ts` — all tuneable limits in one place (Plan §2).
- `.env.example`, `.gitignore`, first git commit.

### Deviation / Assumption

**`@tiptap/extension-collaboration-cursor` is not yet released for Tiptap 3.** The plan calls for collaborator cursors. This package is pinned to Tiptap 2 and cannot be installed alongside Tiptap 3 without a peer-dependency conflict. **Decision:** omit collaboration-cursor for now. It will be revisited in Step 4 (live sync) when the Tiptap team is likely to have released a Tiptap-3-compatible version. The `@tiptap/extension-collaboration` package (Yjs integration) is already installed and will be wired up in Step 2/4. This does not affect Step 1 functionality.

---

## Steps completed

- [x] **Step 1** — Foundation and rich editor (this step)
- [ ] Step 2 — Backend, cloud autosave, anonymous notes and sidebar
- [ ] Step 3 — Sharing, QR codes, open on another device
- [ ] Step 4 — Live sync across devices
- [ ] Step 5 — Images in notes
- [ ] Step 6 — Google sign-in, cross-device sidebar, expiry
- [ ] Step 7 — Security hardening, attack testing and launch

---

## Free-tier limits to watch (Step 2+)

| Service | Limit to watch |
|---|---|
| Supabase | 500 MB DB, 1 GB storage, 2 GB bandwidth / month |
| Vercel | 100 GB bandwidth, 100K function invocations / month |
| Upstash Redis | 10K requests / day on free tier |
| Cloudflare Turnstile | Unlimited on free tier |
