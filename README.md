# TripSplit

Collaborative group-trip planning and fair expense settlement web app — plan your route, build day-by-day itineraries, track shared expenses, and settle up with the fewest payments possible.

Built as a hackathon project (GDG IIT Patna × Hack2Skill).

---

## Key Features

- **Trip Rooms with Invite Codes & PIN Rejoin**
  - Create a trip with required departure and return dates (`#dp`, `#dr`) and share the generated invite code (e.g., `DUNE-CAMEL-26` for the built-in sample trip).
  - Members claim a name protected by a **4-digit PIN** hashed client-side with Web Crypto SHA-256 (`code:name:pin`) so they can rejoin from another browser or device without storing raw PINs.
- **Interactive Route Map & Stop Management**
  - Built with **Leaflet**, **OpenStreetMap** tiles, **Nominatim** destination search, and **OSRM** road routing.
  - Add stops anywhere along the route with automatic best-fit insertion and two-leg distance/duration calculation, plus **reorder (`↑` / `↓`), edit, and remove (`×`)** controls directly on the **Map** tab.
  - Stop dates are required and validated against the trip's date range.
- **Timeline Itinerary Workspace**
  - Vertical multi-leg timeline grouping days between stops, mode emojis (`Car / cab`, `Train`, `Bus`, `Flight`, `Bike / two-wheeler`, `Walking`), Google Maps leg directions links, schedule overlap warnings, and share/copy for WhatsApp.
- **Fair Expense Splitting & Final Checkout**
  - Log shared expenses (`equal`, `exact`, custom participants), enforce join/leave date eligibility for members, view per-person balances and category analytics, close the trip for final checkout, print/save as PDF, or export JSON.
- **AI Assistance via Gemini + Supabase Edge Functions**
  - Stop Ideas (`Getting there`, `Local food`, practical `Tip`), Day Activity suggestions, Leg Travel tips, and two-leg Transport Comparison via [`supabase/functions/tripsplit-ai/index.ts`](supabase/functions/tripsplit-ai/index.ts).
  - Server-side `GEMINI_API_KEY` protection, per-trip-code hourly rate limiting, automatic Flash model fallback, graceful non-blocking fallback UI (`Ideas are not available right now. The rest of your trip works as normal.`), and an organiser **Test AI connection** check on Overview.
- **Cloud Sync & Conflict Protection**
  - Powered by Supabase RPCs (`tripsplit_create_trip`, `tripsplit_get_trip`, `tripsplit_update_trip`) with optimistic version concurrency (`version` counter + retry on conflict) and Supabase Realtime updates, plus automatic local demo mode for `DUNE-CAMEL-26`.
- **Responsive Design & Dark Mode**
  - Tuned for phones (`360px+` with horizontal-scroll-free containers, `44px` touch targets, `16px` mobile inputs) and desktop, with print stylesheet support for final reports.

---

## Project Structure

```text
.
├── index.html                           # Single-file TripSplit frontend (HTML, CSS, JS)
├── TripSplit-supabase-setup.sql         # Supabase Postgres schema & SECURITY DEFINER RPC functions
├── SETUP-GEMINI.txt                     # Supabase CLI + Gemini secret setup notes
└── supabase/
    └── functions/
        └── tripsplit-ai/
            └── index.ts                 # Supabase Edge Function proxying Gemini API requests
```

---

## Quick Start

### 1. Run Locally

Serve the folder with any static HTTP server:

```powershell
py -m http.server 8080
```

Open `http://localhost:8080/` in your browser. You can create a trip or click **Join a Trip → Try the sample code `DUNE-CAMEL-26`** to explore offline/demo data immediately.

### 2. Deploy Static Frontend (Vercel / Static Host)

Deploy the project folder directly (for example via Vercel drag-and-drop or `vercel`). `index.html` is self-contained with zero build steps.

> Note: Keep only your **Supabase anon public key** in `index.html` (`DEFAULT_CLOUD_CONFIG`). Never place `GEMINI_API_KEY` inside client-side HTML/JS.

---

## Backend Setup (Supabase)

### Database & RPCs

Run [`TripSplit-supabase-setup.sql`](TripSplit-supabase-setup.sql) once in the Supabase **SQL Editor** to create:
- `public.tripsplit_trips` table (with row-level security and optimistic `version` locking)
- `public.tripsplit_create_trip`
- `public.tripsplit_get_trip`
- `public.tripsplit_update_trip`

*(Already applied for the configured project? No re-run is required.)*

### Gemini Edge Function (`tripsplit-ai`)

Deploy [`supabase/functions/tripsplit-ai/index.ts`](supabase/functions/tripsplit-ai/index.ts) via Supabase CLI from the project root:

```powershell
supabase login
supabase link --project-ref bxusuqakkgwndvwwlyka
supabase secrets set GEMINI_API_KEY=YOUR_GEMINI_API_KEY
supabase functions deploy tripsplit-ai --no-verify-jwt
```

You can also deploy directly from **Supabase Dashboard → Edge Functions → `tripsplit-ai`** and set `GEMINI_API_KEY` under **Edge Functions → Secrets**.

Supported POST actions on `/functions/v1/tripsplit-ai`:
- `ping` — returns `{ ok, version, geminiConfigured, model }`
- `stop_ideas` — travel notes, local food dishes/spots, and practical tip for a stop
- `day_ideas` — time-ordered day activity suggestions for an itinerary day
- `leg_tips` — mode-specific journey summary, departure advice, book-ahead & packing checklists
- `compare_stop_legs` — compares transport plans when inserting a new stop between two existing stops

---

## Third-Party Services Used

- **Supabase** — PostgreSQL RPC persistence, Realtime broadcast sync, Edge Functions
- **Google Gemini API** — AI route & travel suggestions (server-side only via `tripsplit-ai`)
- **Leaflet & OpenStreetMap** — interactive route map and map tiles
- **Nominatim & OSRM** — destination geocoding search and driving leg estimates
