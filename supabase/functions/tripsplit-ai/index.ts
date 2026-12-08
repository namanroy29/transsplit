import { serve } from "https://deno.land/std@0.224.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const ALLOWED_MODES = [
  "Car / cab",
  "Train",
  "Bus",
  "Flight",
  "Bike / two-wheeler",
  "Walking",
];

const routeSchema = {
  type: "OBJECT",
  properties: {
    summary: { type: "STRING" },
    stops: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          name: { type: "STRING" },
          date: { type: "STRING" },
          mode: { type: "STRING" },
          reason: { type: "STRING" },
        },
        required: ["name", "reason"],
      },
    },
    warnings: { type: "ARRAY", items: { type: "STRING" } },
    dayPlan: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          date: { type: "STRING" },
          activities: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                title: { type: "STRING" },
                time: { type: "STRING" },
                notes: { type: "STRING" },
              },
              required: ["title"],
            },
          },
        },
        required: ["date", "activities"],
      },
    },
  },
  required: ["summary", "stops", "warnings"],
};

const compareSchema = {
  type: "OBJECT",
  properties: {
    recommendation: { type: "STRING" },
    recommendedPlanId: { type: "STRING" },
    plans: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          id: { type: "STRING" },
          label: { type: "STRING" },
          badge: { type: "STRING" },
          leg1Mode: { type: "STRING", enum: ALLOWED_MODES },
          leg1Detail: { type: "STRING" },
          leg2Mode: { type: "STRING", enum: ALLOWED_MODES },
          leg2Detail: { type: "STRING" },
          tradeoff: { type: "STRING" },
          verifyNote: { type: "STRING" },
        },
        required: [
          "id",
          "label",
          "badge",
          "leg1Mode",
          "leg1Detail",
          "leg2Mode",
          "leg2Detail",
          "tradeoff",
        ],
      },
    },
  },
  required: ["recommendation", "recommendedPlanId", "plans"],
};

const ideasSchema = {
  type: "OBJECT",
  properties: {
    travel: {
      type: "OBJECT",
      properties: {
        fromPrev: { type: "STRING" },
        toNext: { type: "STRING" },
      },
      required: ["fromPrev", "toNext"],
    },
    food: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          name: { type: "STRING" },
          why: { type: "STRING" },
        },
        required: ["name", "why"],
      },
    },
    tip: { type: "STRING" },
  },
  required: ["travel", "food", "tip"],
};

const dayIdeasSchema = {
  type: "OBJECT",
  properties: {
    activities: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          time: { type: "STRING" },
          title: { type: "STRING" },
          notes: { type: "STRING" },
        },
        required: ["time", "title", "notes"],
      },
    },
  },
  required: ["activities"],
};

const legTipsSchema = {
  type: "OBJECT",
  properties: {
    summary: { type: "STRING" },
    bestDeparture: { type: "STRING" },
    bookAhead: { type: "ARRAY", items: { type: "STRING" } },
    pack: { type: "ARRAY", items: { type: "STRING" } },
  },
  required: ["summary", "bestDeparture", "bookAhead", "pack"],
};

const AI_VERSION = "2026-12-08.2";
const TRIP_CODE_RE = /^[A-Z]+-[A-Z]+-[0-9]{6}$/;
const RATE_LIMIT_MAX = 20;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const rateLimits = new Map<string, number[]>();
const STATIC_FLASH_MODELS = [
  "gemini-2.5-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini-3.5-flash",
  "gemini-3.8-flash",
  "gemini-2.5-flash",
  "gemini-2.0-flash",
];
let cachedWorkingModel: string | null = null;

async function listAvailableFlashModels(apiKey: string): Promise<string[]> {
  try {
    const res = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=100",
      { headers: { "x-goog-api-key": apiKey } },
    );
    if (!res.ok) return [];
    const data = await res.json().catch(() => ({}));
    const models = Array.isArray(data?.models) ? data.models : [];
    const names = models
      .filter((m: Record<string, unknown>) => {
        const name = String(m?.name || "");
        const methods = Array.isArray(m?.supportedGenerationMethods)
          ? m.supportedGenerationMethods
          : [];
        return (
          methods.includes("generateContent") &&
          /models\/gemini-.*flash/i.test(name) &&
          !/(image|audio|tts|live|thinking|experimental|exp)/i.test(name)
        );
      })
      .map((m: Record<string, unknown>) => String(m.name).replace(/^models\//, ""));
    // Prefer lite / latest versions first
    return names.sort((a: string, b: string) => b.localeCompare(a));
  } catch {
    return [];
  }
}

async function callGeminiWithFallback(
  apiKey: string,
  systemInstruction: string,
  userText: string,
  genConfig: Record<string, unknown>,
) {
  const envModel = cleanStr(Deno.env.get("GEMINI_MODEL") ?? "", 80);
  const tried = new Set<string>();
  const initialQueue = [
    cachedWorkingModel,
    envModel || null,
    ...STATIC_FLASH_MODELS,
  ].filter((m): m is string => Boolean(m));

  const tryModel = async (model: string, allowThinking: boolean) => {
    const cfg = { ...genConfig };
    if (!allowThinking) delete cfg.thinkingConfig;
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents: [{ role: "user", parts: [{ text: userText }] }],
          generationConfig: cfg,
        }),
      },
    );
    const raw = await res.json().catch(() => ({}));
    return { res, raw };
  };

  const runQueue = async (queue: string[]) => {
    let lastResult: { res: Response; raw: Record<string, unknown> } | null = null;
    for (const model of queue) {
      if (tried.has(model)) continue;
      tried.add(model);
      let out = await tryModel(model, true);
      const errMsg = String((out.raw as Record<string, Record<string, unknown>>)?.error?.message || "");
      if (!out.res.ok && out.res.status === 400 && /thinking/i.test(errMsg)) {
        out = await tryModel(model, false);
      }
      if (out.res.ok) {
        cachedWorkingModel = model;
        return out;
      }
      lastResult = out;
      // Stop immediately on auth or rate-limit errors instead of retrying other models
      if (out.res.status === 401 || out.res.status === 403 || out.res.status === 429) {
        return out;
      }
      // Retry next model on 404 (model unavailable/deprecated) or 400 model-specific errors
      if (out.res.status !== 404 && out.res.status !== 400) {
        return out;
      }
    }
    return lastResult;
  };

  let result = await runQueue(initialQueue);
  if (result && !result.res.ok && result.res.status === 404) {
    const discovered = await listAvailableFlashModels(apiKey);
    const remaining = discovered.filter((m) => !tried.has(m)).slice(0, 4);
    if (remaining.length) {
      const retryResult = await runQueue(remaining);
      if (retryResult) result = retryResult;
    }
  }
  return result!;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function isRateLimited(tripCode: string, now = Date.now()): boolean {
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const recent = (rateLimits.get(tripCode) ?? []).filter((ts) => ts > cutoff);
  if (recent.length >= RATE_LIMIT_MAX) {
    rateLimits.set(tripCode, recent);
    return true;
  }
  recent.push(now);
  rateLimits.set(tripCode, recent);
  return false;
}

async function verifyTripExists(tripCode: string): Promise<boolean> {
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error("Supabase environment variables are not configured.");
  }

  const res = await fetch(
    `${supabaseUrl.replace(/\/$/, "")}/rest/v1/rpc/tripsplit_get_trip`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${supabaseAnonKey}`,
      },
      body: JSON.stringify({ p_code: tripCode }),
    },
  );

  if (!res.ok) {
    throw new Error(`Trip verification failed (${res.status}).`);
  }

  const tripData = await res.json();
  return tripData !== null && typeof tripData === "object";
}

function cleanStr(value: unknown, maxLen = 160): string {
  return String(value ?? "").trim().slice(0, maxLen);
}

function sanitizeIdeas(raw: unknown) {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const travel = obj.travel as Record<string, unknown> | undefined;
  if (!travel || typeof travel !== "object") return null;
  if (typeof travel.fromPrev !== "string" || typeof travel.toNext !== "string") return null;
  if (typeof obj.tip !== "string") return null;
  if (!Array.isArray(obj.food)) return null;

  const cleanList = (items: unknown[], limit: number) =>
    items
      .filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && typeof (x as Record<string, unknown>).name === "string" && !!(x as Record<string, unknown>).name && String((x as Record<string, unknown>).name).trim().length > 0)
      .slice(0, limit)
      .map((x) => ({
        name: cleanStr(x.name, 160),
        why: cleanStr(x.why ?? "", 160),
      }));

  const food = cleanList(obj.food, 4);
  if (!food.length) return null;

  return {
    travel: {
      fromPrev: cleanStr(travel.fromPrev, 160),
      toNext: cleanStr(travel.toNext, 160),
    },
    food,
    tip: cleanStr(obj.tip, 160),
  };
}

function normalizeTime24(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  const m = /^(\d{1,2}):([0-5]\d)$/.exec(s);
  if (!m) return null;
  const hh = Number(m[1]);
  if (hh < 0 || hh > 23) return null;
  return String(hh).padStart(2, "0") + ":" + m[2];
}

function sanitizeDayIdeas(raw: unknown) {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.activities)) return null;
  const activities = obj.activities
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const a = item as Record<string, unknown>;
      const time = normalizeTime24(a.time);
      const title = cleanStr(a.title, 60);
      if (!time || !title) return null;
      return {
        time,
        title,
        notes: cleanStr(a.notes ?? "", 100),
      };
    })
    .filter((x): x is { time: string; title: string; notes: string } => x !== null)
    .slice(0, 6);
  if (activities.length < 2) return null;
  return { activities };
}

function sanitizeLegTips(raw: unknown) {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const summary = cleanStr(obj.summary, 180);
  if (!summary || typeof obj.summary !== "string") return null;
  const bestDeparture = cleanStr(obj.bestDeparture ?? "", 120);
  const cleanTags = (arr: unknown) =>
    Array.isArray(arr)
      ? arr
          .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
          .map((s) => cleanStr(s, 80))
          .slice(0, 3)
      : [];
  return {
    summary,
    bestDeparture,
    bookAhead: cleanTags(obj.bookAhead),
    pack: cleanTags(obj.pack),
  };
}

function cleanStopName(value: unknown, fallback = "Stop"): string {
  const s = String(value ?? "").trim().slice(0, 120);
  return s || fallback;
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") {
    return jsonResponse({ error: "Use POST for AI route planning." }, 405);
  }

  try {
    const apiKey = Deno.env.get("GEMINI_API_KEY");
    const body = await req.json();
    const action = String(body?.action ?? "plan_route").trim();

    if (action === "ping") {
      return jsonResponse({
        ok: true,
        version: AI_VERSION,
        geminiConfigured: Boolean(apiKey && apiKey.trim()),
        model: cachedWorkingModel || STATIC_FLASH_MODELS[0],
      });
    }

    if (!apiKey) {
      return jsonResponse({ error: "AI service not configured" }, 503);
    }

    const tripCode = typeof body?.tripCode === "string" ? body.tripCode.trim() : "";
    if (!TRIP_CODE_RE.test(tripCode)) {
      return jsonResponse({ error: "A valid tripCode is required." }, 400);
    }

    const exists = await verifyTripExists(tripCode);
    if (!exists) {
      return jsonResponse({ error: "Trip not found" }, 403);
    }

    if (isRateLimited(tripCode)) {
      return jsonResponse(
        { error: "Daily AI limit reached (20 requests/hour per trip). Try again later." },
        429,
      );
    }

    const trip = body?.trip ?? {};

    let systemInstruction = "";
    let userText = "";
    let responseSchema: Record<string, unknown> = routeSchema;

    if (action === "compare_stop_legs") {
      const insertion = body?.insertion ?? {};
      const prevName = cleanStopName(insertion?.previousStop?.name, "");
      const newName = cleanStopName(insertion?.newStop?.name, "");
      const nextName = cleanStopName(insertion?.nextStop?.name, "");

      if (!prevName || !newName || !nextName) {
        throw new Error("Previous stop, new stop, and next stop names are required.");
      }

      const leg1 = insertion?.leg1 ?? {};
      const leg2 = insertion?.leg2 ?? {};

      systemInstruction =
        "You are TripSplit's practical group-trip transport advisor. A trip member is inserting one new stop into an existing route, creating two legs: Previous stop -> New stop, and New stop -> Next stop. Compare 3 realistic transport plans (2 if very short/walking distance) across the supplied modes. Use the provided distances and estimated road durations. Keep labels concise and scannable. Do not invent live ticket prices, train numbers, flight numbers, or guaranteed schedules. Highlight practical tradeoffs for a group (door-to-door convenience, group cost sharing, road fatigue, rail/bus/flight suitability) and note what the group should verify before booking.";

      userText = `Trip context:\n${JSON.stringify({
        name: trip?.name || "",
        currency: trip?.currency || "",
        memberCount: trip?.memberCount || 1,
        startDate: trip?.startDate || "",
        endDate: trip?.endDate || "",
      })}\n\nAffected legs:\n- Leg 1: ${prevName} -> ${newName} (${JSON.stringify(leg1)})\n- Leg 2: ${newName} -> ${nextName} (${JSON.stringify(leg2)})`;

      responseSchema = compareSchema;
    } else if (action === "stop_ideas") {
      const rawStopName = body?.stop?.name;
      if (typeof rawStopName !== "string" || !rawStopName.trim() || rawStopName.trim().length > 80) {
        return jsonResponse({ error: "stop.name must be a non-empty string of at most 80 characters." }, 400);
      }
      const stopName = rawStopName.trim();
      const lat = body?.stop?.lat != null && Number.isFinite(Number(body.stop.lat)) ? Number(body.stop.lat) : null;
      const lon = body?.stop?.lon != null && Number.isFinite(Number(body.stop.lon)) ? Number(body.stop.lon) : null;
      const prevName = body?.prevStop?.name ? cleanStr(body.prevStop.name, 80) : "";
      const nextName = body?.nextStop?.name ? cleanStr(body.nextStop.name, 80) : "";
      const safeTrip = {
        name: cleanStr(trip?.name ?? "", 80),
        startDate: cleanStr(trip?.startDate ?? "", 20),
        endDate: cleanStr(trip?.endDate ?? "", 20),
        memberCount: Math.max(1, Math.min(100, Math.round(Number(trip?.memberCount) || 1))),
      };

      systemInstruction =
        'Return ONLY a raw JSON object (no markdown fences) in this exact shape: {"travel":{"fromPrev":"short text or empty","toNext":"short text or empty"},"food":[{"name":"","why":""}],"tip":"one short practical tip"}. Provide 3 to 4 local dishes or food spots in "food". Suggestions only; rough travel estimates are fine. Never mention prices, costs, budgets, currency, or splitting money. Keep every "why" under 100 characters.';

      userText = `Trip context: ${JSON.stringify(safeTrip)}\nStop: ${stopName}${lat !== null && lon !== null ? ` (lat ${lat.toFixed(4)}, lon ${lon.toFixed(4)})` : ""}\nPrevious stop: ${prevName || "none"}\nNext stop: ${nextName || "none"}`;

      responseSchema = ideasSchema;
    } else if (action === "day_ideas") {
      const rawStopName = body?.stop?.name;
      if (typeof rawStopName !== "string" || !rawStopName.trim()) {
        return jsonResponse({ error: "stop.name is required." }, 400);
      }
      const stopName = cleanStr(rawStopName, 80);
      const nextName = body?.nextStop?.name ? cleanStr(body.nextStop.name, 80) : "";
      const dayDate = cleanStr(body?.day?.date ?? "", 20);
      const dayTitle = cleanStr(body?.day?.title ?? "", 80);
      const existing = Array.isArray(body?.existing)
        ? body.existing
            .filter((x: unknown): x is string => typeof x === "string" && x.trim().length > 0)
            .map((x: string) => cleanStr(x, 80))
            .slice(0, 8)
        : [];
      const safeTrip = {
        name: cleanStr(trip?.name ?? "", 80),
        startDate: cleanStr(trip?.startDate ?? "", 20),
        endDate: cleanStr(trip?.endDate ?? "", 20),
        memberCount: Math.max(1, Math.min(100, Math.round(Number(trip?.memberCount) || 1))),
      };

      systemInstruction =
        'Return ONLY a raw JSON object (no markdown fences) in this exact shape: {"activities":[{"time":"09:30","title":"","notes":""}]}. Suggest 4 to 6 realistic activities for that day at the stop in sensible chronological order using 24-hour "HH:MM" times, short titles (max 60 characters), and short notes (max 100 characters). Avoid repeating any activity in existing. Suggestions only; never mention prices, costs, budgets, currency, or splitting money.';

      userText = `Trip: ${JSON.stringify(safeTrip)}\nStop: ${stopName}${nextName ? ` (next stop: ${nextName})` : ""}\nDay: ${dayTitle || "Trip day"}${dayDate ? ` on ${dayDate}` : ""}\nExisting activities to avoid repeating: ${JSON.stringify(existing)}`;

      responseSchema = dayIdeasSchema;
    } else if (action === "leg_tips") {
      const rawFrom = body?.from?.name;
      const rawTo = body?.to?.name;
      if (typeof rawFrom !== "string" || !rawFrom.trim() || typeof rawTo !== "string" || !rawTo.trim()) {
        return jsonResponse({ error: "from.name and to.name are required." }, 400);
      }
      const fromName = cleanStr(rawFrom, 80);
      const toName = cleanStr(rawTo, 80);
      const mode = typeof body?.mode === "string" ? body.mode.trim() : "";
      if (!ALLOWED_MODES.includes(mode)) {
        return jsonResponse({ error: "Invalid travel mode." }, 400);
      }
      const dist = body?.distanceKm != null && Number.isFinite(Number(body.distanceKm)) ? Math.round(Number(body.distanceKm)) : null;
      const dur = body?.durationMin != null && Number.isFinite(Number(body.durationMin)) ? Math.round(Number(body.durationMin)) : null;
      const dateStr = cleanStr(body?.date ?? "", 40);
      const startDate = cleanStr(trip?.startDate ?? "", 20);
      const endDate = cleanStr(trip?.endDate ?? "", 20);

      systemInstruction =
        'Return ONLY a raw JSON object (no markdown fences) in this exact shape: {"summary":"one sentence","bestDeparture":"short text","bookAhead":["max 3 short items"],"pack":["max 3 short items"]}. Give practical travel advice for this group leg. Do not invent exact train or flight numbers, prices, costs, budgets, splitting money, or guaranteed schedules.';

      userText = `Leg: ${fromName} -> ${toName}\nMode: ${mode}${dateStr ? `\nDates: ${dateStr}` : ""}${startDate || endDate ? `\nTrip window: ${startDate || "?"} to ${endDate || "?"}` : ""}${dist !== null ? `\nApprox distance: ${dist} km` : ""}${dur !== null ? `\nApprox duration: ${dur} min` : ""}`;

      responseSchema = legTipsSchema;
    } else {
      const prompt = String(body?.prompt ?? "").trim();
      if (!prompt || prompt.length > 2500) {
        throw new Error("Please provide a route request under 2,500 characters.");
      }

      systemInstruction =
        "You are TripSplit's practical group-trip planning assistant. Return a proposed itinerary only; never claim that you have changed the user's trip. Use the supplied trip context. Preserve the given origin and destination as the first and last stops. Suggest realistic intermediate stops and a sensible order. Do not invent exact opening hours, live traffic, ticket prices, reservations, or guaranteed travel durations. If dates are unknown, leave stop dates blank. If dates are supplied, use YYYY-MM-DD and stay within the trip date range. Make conservative suggestions, note uncertainty, and include warnings for long travel days or details the group should verify. Keep the number of stops appropriate to the trip length. Day activities should only use dates present in the trip context.";

      userText = `Trip context:\n${JSON.stringify(trip)}\n\nUser request:\n${prompt}`;
      responseSchema = routeSchema;
    }

    const isIdeasAction = action === "stop_ideas" || action === "day_ideas" || action === "leg_tips";
    const genConfig: Record<string, unknown> = {
      temperature: 0.3,
      responseMimeType: "application/json",
      responseSchema,
    };
    if (isIdeasAction) {
      genConfig.thinkingConfig = { thinkingBudget: 0 };
    }

    const { res: geminiResponse, raw } = await callGeminiWithFallback(
      apiKey,
      systemInstruction,
      userText,
      genConfig,
    );
    if (!geminiResponse.ok) {
      const message = cleanStr(
        (raw as Record<string, Record<string, unknown>>)?.error?.message ||
          `Gemini request failed (${geminiResponse.status}).`,
        120,
      );
      if (isIdeasAction) {
        if (geminiResponse.status === 429 || /quota|rate|resource_exhausted/i.test(message)) {
          return jsonResponse({ error: "Daily AI limit reached, try again later" }, 429);
        }
        return jsonResponse({ error: `Gemini error (${geminiResponse.status}): ${message}` }, 502);
      }
      throw new Error(message);
    }

    const text =
      raw?.candidates?.[0]?.content?.parts
        ?.map((p: { text?: string }) => p.text || "")
        .join("") || "";
    if (!text) {
      if (isIdeasAction) {
        return jsonResponse({ error: "AI returned an empty response" }, 502);
      }
      throw new Error("Gemini returned an empty suggestion. Please try again.");
    }

    if (isIdeasAction) {
      const stripped = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
      let parsedObj: unknown = null;
      try {
        parsedObj = JSON.parse(stripped);
      } catch {
        return jsonResponse({ error: "AI returned malformed JSON" }, 502);
      }
      if (action === "stop_ideas") {
        const checked = sanitizeIdeas(parsedObj);
        if (!checked) return jsonResponse({ error: "AI stop ideas missing required fields" }, 502);
        return jsonResponse({ ideas: checked });
      }
      if (action === "day_ideas") {
        const checked = sanitizeDayIdeas(parsedObj);
        if (!checked) return jsonResponse({ error: "AI day ideas missing required fields" }, 502);
        return jsonResponse({ ideas: checked });
      }
      const checkedTips = sanitizeLegTips(parsedObj);
      if (!checkedTips) return jsonResponse({ error: "AI leg tips missing required fields" }, 502);
      return jsonResponse({ tips: checkedTips });
    }

    const parsed = JSON.parse(text);

    if (action === "compare_stop_legs") {
      if (!Array.isArray(parsed.plans) || parsed.plans.length === 0) {
        throw new Error("Gemini did not return transport options to compare.");
      }
      return new Response(JSON.stringify({ comparison: parsed }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!Array.isArray(parsed.stops) || parsed.stops.length < 2) {
      throw new Error("Gemini did not return a usable route. Please try a more specific request.");
    }

    return new Response(JSON.stringify({ proposal: parsed }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    return new Response(
      JSON.stringify({
        error: error instanceof Error ? error.message : "Unexpected AI planning error.",
      }),
      {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      },
    );
  }
});
