// Pure helpers for Akinator's mobile JSON API (the transport the
// Akinator app uses). The web host (e.g. en.akinator.com) is served
// behind a Cloudflare managed challenge for plain HTTP clients on
// some subdomains (en/ru as of Dec 2026); the mobile WS servers
// discovered through the instances directory are not.
//
// Protocol credit: this flow follows the Akinator app API as
// implemented by the akipy Python client (MIT, by advnpzn).
//
// Flow: GET the instances directory (XML) to find the WS base URL
// for a (language, subject) pair, then plain GETs against it:
//   new_session -> answer / cancel_answer / list (guess probe)
//   -> choice (submitWin) / exclusion + answer(step=-1) (continue)
// State between calls is (channel, session, signature) from the
// new_session identification block.

export const MOBILE_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 14) Akinator";

export const MOBILE_HEADERS: Record<string, string> = {
  "user-agent": MOBILE_USER_AGENT,
  accept: "application/json",
};

export const INSTANCES_URL =
  "https://global3.akinator.com/ws/instances_v2.php" +
  "?media_id=14&footprint=cd8e6509f3420878e18d75b9831b317f&mode=https";

export const MOBILE_DIRECTORY_TTL_MS = 60 * 60 * 1000;
export const MOBILE_GUESS_THRESHOLD = 80;

let directoryCache: { at: number; map: Map<string, string[]> } | null = null;

export function getCachedInstances(now: number = Date.now()): Map<string, string[]> | undefined {
  if (directoryCache && now - directoryCache.at < MOBILE_DIRECTORY_TTL_MS) {
    return directoryCache.map;
  }
  return undefined;
}

export function storeInstances(map: Map<string, string[]>, now: number = Date.now()): void {
  directoryCache = { at: now, map };
}

export function clearInstancesCache(): void {
  directoryCache = null;
}

const SOUNDLIKE_COMPLETIONS = new Set(["SOUNDLIKE", "WARN - NO QUESTION"]);
const RETRYABLE_START_COMPLETIONS = new Set([
  "KO - REFUSED",
  "KO - BAD URL",
  "KO - MISSING PARAMETERS",
]);

export type MobileCompletion = "ok" | "soundlike" | "timeout" | "retryable-start" | "ko";

export function classifyMobileCompletion(data: { completion?: unknown }): MobileCompletion {
  const completion = String(data?.completion ?? "");
  if (completion === "OK") return "ok";
  if (completion === "KO - TIMEOUT") return "timeout";
  if (SOUNDLIKE_COMPLETIONS.has(completion)) return "soundlike";
  if (RETRYABLE_START_COMPLETIONS.has(completion)) return "retryable-start";
  return "ko";
}

function validServerUrl(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || !url.hostname) return undefined;
    if (url.username || url.password) return undefined;
    return raw.replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

function tagText(block: string, tag: string): string {
  const match = block.match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
  return match?.[1]?.trim() ?? "";
}

/**
 * Parse the instances directory XML into a map keyed by
 * `${langId}|${subjectId}` (e.g. "en|1") of WS base URLs, base URL
 * first, then candidates, deduplicated. Only https URLs without
 * embedded credentials are kept.
 */
export function parseInstancesXml(xml: string): Map<string, string[]> {
  const servers = new Map<string, string[]>();
  const blocks = xml.match(/<INSTANCE>[\s\S]*?<\/INSTANCE>/g) ?? [];
  for (const block of blocks) {
    const lang = tagText(block, "LANG_ID").toLowerCase();
    const subject = tagText(block, "SUBJ_ID");
    if (!lang || !subject) continue;
    const urls: string[] = [];
    const seen = new Set<string>();
    const push = (raw: string) => {
      const valid = validServerUrl(raw);
      if (valid && !seen.has(valid)) {
        seen.add(valid);
        urls.push(valid);
      }
    };
    const base = tagText(block, "URL_BASE_WS");
    if (base) push(base);
    const candidatesBlock = block.match(/<CANDIDATS>([\s\S]*?)<\/CANDIDATS>/)?.[1] ?? "";
    for (const candidate of candidatesBlock.matchAll(/<URL>([^<]*)<\/URL>/g)) {
      push(candidate[1].trim());
    }
    if (urls.length === 0) continue;
    const key = `${lang}|${subject}`;
    const bucket = servers.get(key) ?? [];
    for (const url of urls) {
      if (!bucket.includes(url)) bucket.push(url);
    }
    servers.set(key, bucket);
  }
  return servers;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

export function unescapeHtml(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    if (entity.startsWith("#")) {
      const code = parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[entity] ?? whole;
  });
}

// Mood-image selection (the site's non-animated PNG fallback):
// the per-answer scores in each response pick the next mood, and
// the transition from the previous mood picks the image. Mirrors
// the transitions used by the reference Python client (akipy, MIT).
export const MOOD_IMAGES: Record<string, string> = {
  "confiant:confiant": "mobile",
  "confiant:serein+": "surprise",
  "confiant:serein-": "surprise",
  "confiant:inquiet+": "surprise",
  "confiant:inquiet-": "surprise",
  "serein+:serein+": "serein_1",
  "serein+:serein-": "concentration",
  "serein-:serein-": "serein_2",
  "serein-:serein+": "inspiration_legere",
  "serein+:inquiet+": "surprise",
  "serein+:inquiet-": "surprise",
  "serein-:inquiet+": "concentration",
  "serein-:inquiet-": "surprise",
  "inquiet+:serein+": "inspiration_forte",
  "inquiet+:serein-": "concentration",
  "inquiet-:serein+": "inspiration_forte",
  "inquiet-:serein-": "inspiration_forte",
  "inquiet+:inquiet+": "inquiet",
  "inquiet+:inquiet-": "leger_decouragement",
  "inquiet-:inquiet+": "concentration_intense",
  "inquiet-:inquiet-": "decouragement",
  "serein+:confiant": "inspiration_forte",
  "serein-:confiant": "inspiration_forte",
  "inquiet+:confiant": "inspiration_forte",
  "inquiet-:confiant": "inspiration_forte",
};

export function moodForScore(score: number, step: number): string {
  if (score >= (step <= 30 ? 50 + step * 1.4 : 92)) return "confiant";
  if (score >= (step <= 30 ? 15 + step * 2.3 : 85)) return "serein+";
  if (score >= (step <= 30 ? -15 + step * 3 : 75)) return "serein-";
  if (score >= (step <= 30 ? -25 + step * 2.5 : 50)) return "inquiet+";
  return "inquiet-";
}

export function parseAnswerScores(value: unknown): number[] | undefined {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    if (!Array.isArray(parsed) || parsed.length !== 5) return undefined;
    const scores = parsed.map((entry) => {
      const raw = entry && typeof entry === "object" ? (entry as any).reponse : entry;
      return Number(raw);
    });
    return scores.every((n) => Number.isFinite(n)) ? scores : undefined;
  } catch {
    return undefined;
  }
}

export interface MobileIdentification {
  channel: string;
  session: string;
  signature: string;
}

export function parseIdentification(value: unknown): MobileIdentification | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const session = String(raw.session ?? "").trim();
  const signature = String(raw.signature ?? "").trim();
  if (!session || !signature) return undefined;
  let channel: string;
  try {
    channel = String(parseInt(String(raw.channel ?? "0"), 10));
  } catch {
    return undefined;
  }
  if (channel === "NaN") return undefined;
  return { channel, session, signature };
}

export interface MobileProposal {
  id: string;
  baseId: string;
  blocked: boolean;
  name: string;
  description: string;
  photo: string;
  pseudo: string;
  flagPhoto: number;
}

export function parseProposal(element: unknown): MobileProposal | undefined {
  if (!element || typeof element !== "object" || Array.isArray(element)) return undefined;
  const raw = element as Record<string, unknown>;
  const id = String(raw.id ?? raw.id_base ?? "").trim();
  if (!id) return undefined;
  const baseRaw = raw.id_base ?? raw.id;
  return {
    id,
    baseId: String(baseRaw ?? "").trim(),
    blocked: String(raw.valide_contrainte ?? "1") === "0",
    name: unescapeHtml(String(raw.name ?? "")),
    description: unescapeHtml(String(raw.description ?? "")),
    photo: String(raw.absolute_picture_path ?? ""),
    pseudo: String(raw.pseudo ?? ""),
    flagPhoto: Number(raw.flag_photo ?? 0) || 0,
  };
}
