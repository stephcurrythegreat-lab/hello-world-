import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { URL } from "node:url";
import { pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";

const root = resolve(".");
const publicDir = join(root, "public");
const dataDir = process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : join(root, "data");
const memoryFile = join(dataDir, "memory.json");
const usersFile = join(dataDir, "users.json");
const sessionsFile = join(dataDir, "sessions.json");
const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || "127.0.0.1";

const stopWords = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "can", "do", "for",
  "from", "had", "has", "have", "how", "i", "in", "is", "it", "its", "me",
  "my", "of", "on", "or", "our", "that", "the", "their", "this", "to", "was",
  "we", "were", "what", "when", "where", "which", "who", "why", "with", "you",
  "your", "about", "content", "remember", "saved", "tell", "find"
]);

const topicGroups = {
  Gaming: ["gaming", "fps", "gpu", "rtx", "dlss", "nvidia", "amd", "benchmark", "pc", "laptop", "steam", "xbox", "playstation"],
  Finance: ["finance", "stock", "market", "invest", "bitcoin", "crypto", "money", "bank", "trading", "inflation", "rate"],
  Coding: ["code", "coding", "developer", "javascript", "python", "api", "software", "github", "programming", "react", "server"],
  Productivity: ["productivity", "habit", "focus", "workflow", "notion", "calendar", "todo", "meeting", "learn", "study"],
  Travel: ["travel", "flight", "hotel", "trip", "guide", "city", "airport", "vacation", "restaurant", "itinerary"],
  "AI News": ["ai", "openai", "model", "llm", "chatgpt", "agent", "machine", "neural", "prompt", "automation"],
  Home: ["rug", "clean", "cleaning", "home", "stain", "vacuum", "brush", "wash", "carpet", "kitchen"],
  Music: ["drum", "drummer", "music", "band", "song", "album", "guitar", "artist", "poll"]
};

const embeddingDimensions = 96;

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};

await ensureMemory();
await ensureUsers();

const server = createServer(async (req, res) => {
  try {
    const requestUrl = new URL(req.url, `http://${req.headers.host}`);

    if (req.method === "GET" && requestUrl.pathname === "/api/auth/me") {
      const user = await getCurrentUser(req);
      return sendJson(res, 200, { user: publicUser(user) });
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/auth/signup") {
      const body = await readJsonBody(req);
      const result = await signup(body);
      return sendJson(res, 201, { user: publicUser(result.user) }, { "set-cookie": sessionCookie(result.sessionId) });
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/auth/login") {
      const body = await readJsonBody(req);
      const result = await login(body);
      return sendJson(res, 200, { user: publicUser(result.user) }, { "set-cookie": sessionCookie(result.sessionId) });
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/auth/logout") {
      await logout(req);
      return sendJson(res, 200, { ok: true }, { "set-cookie": expiredSessionCookie() });
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/summaries") {
      const user = await requireUser(req);
      const body = await readJsonBody(req);
      const result = await saveSummary(body.url, user.id);
      return sendJson(res, 201, result);
    }

    if (req.method === "GET" && requestUrl.pathname === "/api/summaries") {
      const user = await requireUser(req);
      const memory = await readMemory();
      return sendJson(res, 200, { summaries: userSummaries(memory, user.id).map(enrichMemoryItem) });
    }

    if (req.method === "GET" && requestUrl.pathname === "/api/search") {
      const user = await requireUser(req);
      const query = requestUrl.searchParams.get("q") || "";
      const results = await searchMemory(query, user.id);
      return sendJson(res, 200, { query, results });
    }

    if (req.method === "GET" && requestUrl.pathname === "/api/graph") {
      const user = await requireUser(req);
      const memory = await readMemory();
      return sendJson(res, 200, buildMemoryGraph(userSummaries(memory, user.id).map(enrichMemoryItem)));
    }

    if (req.method === "GET" && requestUrl.pathname === "/api/ask") {
      const user = await requireUser(req);
      const query = requestUrl.searchParams.get("q") || "";
      const results = await searchMemory(query, user.id);
      return sendJson(res, 200, { query, answer: answerFromMemory(query, results), results });
    }

    if (req.method === "DELETE" && requestUrl.pathname.startsWith("/api/summaries/")) {
      const user = await requireUser(req);
      const id = decodeURIComponent(requestUrl.pathname.split("/").pop());
      const memory = await readMemory();
      const nextSummaries = memory.summaries.filter((item) => item.id !== id || item.userId !== user.id);
      await writeMemory({ summaries: nextSummaries });
      return sendJson(res, 200, { deleted: memory.summaries.length !== nextSummaries.length });
    }

    return serveStatic(req, res, requestUrl.pathname);
  } catch (error) {
    console.error(error);
    return sendJson(res, error.status || 500, { error: error.message || "Something went wrong." });
  }
});

server.listen(port, host, () => {
  console.log(`Summary Memory is running at http://${host}:${port}`);
});

async function saveSummary(rawUrl, userId) {
  const url = normalizeUrl(rawUrl);
  const fetched = await fetchUrlContent(url);
  const extracted = await extractContent(fetched, url);
  const summary = summarize(extracted.text, extracted.title, url, extracted.sourceType);
  const enriched = enrichExtractedContent({ ...extracted, summary, url });
  const memory = await readMemory();
  const existingIndex = memory.summaries.findIndex((item) => item.url === url && item.userId === userId);
  const item = {
    id: existingIndex >= 0 ? memory.summaries[existingIndex].id : crypto.randomUUID(),
    userId,
    url,
    ...enriched,
    savedAt: new Date().toISOString()
  };

  if (existingIndex >= 0) {
    memory.summaries[existingIndex] = item;
  } else {
    memory.summaries.unshift(item);
  }

  await writeMemory(memory);
  return { message: "Summary generated and saved to memory.", item };
}

async function fetchUrlContent(url) {
  const response = await fetchWithBrowserHeaders(url);

  if (!response.ok) {
    if (response.status === 429) {
      const fallback = await fetchRateLimitedFallback(url);
      if (fallback) return fallback;
      return {
        body: JSON.stringify({
          title: safeHostname(url),
          url,
          note: "This website rate-limited the hosted app, so the page content could not be fetched. Try again later, or paste a different source URL."
        }),
        contentType: "application/json",
        finalUrl: url
      };
    }
    throw httpError(response.status, `Could not fetch URL: ${response.status} ${response.statusText}`);
  }

  const contentType = response.headers.get("content-type") || "";
  const body = await response.text();
  return { body, contentType, finalUrl: response.url || url };
}

async function fetchWithBrowserHeaders(url) {
  return fetch(url, {
    redirect: "follow",
    headers: {
      "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125 Safari/537.36",
      "accept": "text/html,text/plain,application/json;q=0.8,*/*;q=0.5",
      "accept-language": "en-US,en;q=0.9"
    }
  });
}

async function fetchRateLimitedFallback(url) {
  if (!isYouTubeUrl(url)) return null;

  try {
    const oembedUrl = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`;
    const response = await fetch(oembedUrl, {
      headers: {
        "user-agent": "SummaryMemory/1.0 (+hosted app)",
        "accept": "application/json"
      }
    });
    if (!response.ok) return null;
    const data = await response.json();
    return {
      body: JSON.stringify({
        title: data.title,
        author: data.author_name,
        thumbnail: data.thumbnail_url,
        note: "YouTube rate-limited full page access, so only public embed metadata was available."
      }),
      contentType: "application/json",
      finalUrl: url
    };
  } catch {
    return null;
  }
}

async function extractContent({ body, contentType }, url) {
  if (contentType.includes("application/json")) {
    const text = body.replace(/[{}[\]",:]/g, " ");
    return { title: new URL(url).hostname, text: cleanText(text), sourceType: "json" };
  }

  if (contentType.includes("text/plain")) {
    return { title: new URL(url).hostname, text: cleanText(body), sourceType: "text" };
  }

  const title =
    getMeta(body, "og:title") ||
    getMeta(body, "twitter:title") ||
    matchTag(body, "title") ||
    new URL(url).hostname;
  const description = getMeta(body, "og:description") || getMeta(body, "description") || getMeta(body, "twitter:description");
  const thumbnail = getMeta(body, "og:image") || getMeta(body, "twitter:image");
  const sourceType = detectSourceType(url, body);
  const videoTranscript = sourceType === "video" ? await extractVideoTranscript(body, url) : "";
  const articleText = extractArticleText(body);
  const text = sourceType === "video"
    ? videoTranscript
    : cleanText([description, articleText].filter(Boolean).join(" "));

  return {
    title: cleanText(title),
    description: cleanText(description),
    thumbnail,
    text: text || cleanText(description || title),
    sourceType
  };
}

function enrichExtractedContent({ title, description, text, sourceType, summary, thumbnail, url }) {
  const sourceText = cleanText(text);
  const searchable = cleanText([title, description, summary, sourceText, url].join(" "));
  const category = inferCategory(searchable);
  const tags = inferTags(searchable, category);
  const highlights = extractHighlights(sourceText || summary);
  const summaries = buildSummaryLayers(summary, sourceText, title, sourceType);
  const embedding = embedText(searchable);

  return {
    title,
    summary,
    sourceType,
    category,
    tags,
    thumbnail: thumbnail || "",
    site: safeHostname(url),
    readingTime: estimateReadingTime(sourceText || summary),
    sentiment: inferSentiment(searchable),
    importance: scoreImportance(searchable, sourceType, highlights),
    highlights,
    summaries,
    embedding,
    sourceText: trimToWords(sourceText, 280)
  };
}

function enrichMemoryItem(item) {
  const legacySummary = item.sourceType === "video" && isLowValueVideoSentence(item.summary || "")
    ? "I couldn't access captions or a transcript for this video, so I can't accurately summarize what it says."
    : item.summary || "";
  const sourceText = legacySummary === item.summary ? item.sourceText || legacySummary : legacySummary;
  if (item.embedding && item.summaries && item.highlights && item.category && legacySummary === item.summary) return item;
  return {
    ...item,
    ...enrichExtractedContent({
      title: item.title || safeHostname(item.url),
      description: item.description || "",
      text: sourceText,
      sourceType: item.sourceType || "article",
      summary: legacySummary,
      thumbnail: item.thumbnail || "",
      url: item.url
    }),
    id: item.id,
    url: item.url,
    savedAt: item.savedAt
  };
}

function extractArticleText(html) {
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ");

  const priorityBlocks = [...stripped.matchAll(/<(article|main|section)[^>]*>([\s\S]*?)<\/\1>/gi)]
    .map((match) => tagsToText(match[2]))
    .sort((a, b) => b.length - a.length);

  if (priorityBlocks[0]?.length > 350) {
    return priorityBlocks[0];
  }

  const paragraphs = [...stripped.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map((match) => tagsToText(match[1]));
  if (paragraphs.join(" ").length > 200) {
    return paragraphs.join(" ");
  }

  return tagsToText(stripped);
}

async function extractVideoTranscript(html, url) {
  if (!isYouTubeUrl(url)) return "";

  const playerResponse = extractYouTubePlayerResponse(html);
  const captionTracks = playerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  const englishTrack =
    captionTracks.find((track) => /^en\b/i.test(track.languageCode || "")) ||
    captionTracks.find((track) => /english/i.test(track.name?.simpleText || "")) ||
    captionTracks[0];

  if (!englishTrack?.baseUrl) return "";

  try {
    const transcriptUrl = englishTrack.baseUrl.includes("fmt=")
      ? englishTrack.baseUrl
      : `${englishTrack.baseUrl}&fmt=json3`;
    const response = await fetch(transcriptUrl, {
      headers: {
        "user-agent": "SummaryMemory/1.0 (+local app)",
        "accept": "application/json,text/xml,text/plain,*/*"
      }
    });
    if (!response.ok) return "";

    const body = await response.text();
    const transcript = parseCaptionBody(body);
    if (isUsableTranscript(transcript)) return transcript;
  } catch {
    // Fall through to YouTube's transcript panel endpoint below.
  }

  return extractYouTubeTranscriptPanel(html);
}

async function extractYouTubeTranscriptPanel(html) {
  const apiKey = matchConfigValue(html, "INNERTUBE_API_KEY");
  const clientName = matchConfigValue(html, "INNERTUBE_CLIENT_NAME") || "WEB";
  const clientVersion = matchConfigValue(html, "INNERTUBE_CLIENT_VERSION");
  const visitorData = matchConfigValue(html, "VISITOR_DATA");
  const transcriptParams = extractTranscriptParams(html);
  if (!apiKey || !clientVersion || !transcriptParams) return "";

  try {
    const response = await fetch(`https://www.youtube.com/youtubei/v1/get_transcript?key=${encodeURIComponent(apiKey)}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "SummaryMemory/1.0 (+local app)"
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName,
            clientVersion,
            visitorData,
            hl: "en",
            gl: "US"
          }
        },
        params: decodeURIComponent(transcriptParams)
      })
    });
    if (!response.ok) return "";

    const data = await response.json();
    const transcript = extractTranscriptSegments(data);
    return isUsableTranscript(transcript) ? transcript : "";
  } catch {
    return "";
  }
}

function isUsableTranscript(text) {
  const cleaned = cleanText(text);
  if (cleaned.length < 180) return false;
  if (/\b(pdf cleaning guides|patreon-exclusive|what's included|press copyright|terms privacy|youtube works|nfl sunday ticket)\b/i.test(cleaned)) {
    return false;
  }
  return true;
}

function matchConfigValue(html, key) {
  const match = html.match(new RegExp(`"${escapeRegExp(key)}":"([^"]+)`));
  return match ? match[1] : "";
}

function extractTranscriptParams(html) {
  const match = html.match(/"getTranscriptEndpoint":\{"params":"([^"]+)/);
  return match ? match[1] : "";
}

function extractTranscriptSegments(data) {
  const segments = [];
  walkJson(data, (value) => {
    const runs = value?.transcriptSegmentRenderer?.snippet?.runs;
    if (runs) {
      segments.push(runs.map((run) => run.text || "").join(""));
    }
  });
  return cleanTranscriptText(segments.join(" "));
}

function walkJson(value, visit) {
  if (!value || typeof value !== "object") return;
  visit(value);
  if (Array.isArray(value)) {
    for (const item of value) walkJson(item, visit);
    return;
  }
  for (const item of Object.values(value)) walkJson(item, visit);
}

function extractYouTubePlayerResponse(html) {
  const markers = ["ytInitialPlayerResponse =", "ytInitialPlayerResponse=", "ytInitialPlayerResponse\":{"];
  for (const marker of markers) {
    const markerIndex = html.indexOf(marker);
    if (markerIndex === -1) continue;
    const objectStart = html.indexOf("{", markerIndex);
    const jsonText = extractBalancedJsonObject(html, objectStart);
    if (!jsonText) continue;
    try {
      return JSON.parse(jsonText);
    } catch {
      continue;
    }
  }
  return null;
}

function extractBalancedJsonObject(text, start) {
  if (start < 0 || text[start] !== "{") return "";

  let depth = 0;
  let inString = false;
  let escapeNext = false;

  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (escapeNext) {
      escapeNext = false;
      continue;
    }
    if (character === "\\") {
      escapeNext = true;
      continue;
    }
    if (character === "\"") {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (character === "{") depth += 1;
    if (character === "}") depth -= 1;
    if (depth === 0) return text.slice(start, index + 1);
  }

  return "";
}

function parseCaptionBody(body) {
  try {
    const data = JSON.parse(body);
    const text = (data.events || [])
      .flatMap((event) => event.segs || [])
      .map((segment) => segment.utf8 || "")
      .join(" ");
    return cleanTranscriptText(text);
  } catch {
    return cleanTranscriptText(tagsToText(body));
  }
}

function cleanTranscriptText(text) {
  return cleanText(
    decodeEntities(text)
      .replace(/\[[^\]]+\]/g, " ")
      .replace(/\s+([,.!?])/g, "$1")
  );
}

function summarize(text, title, url, sourceType = "article") {
  const cleaned = cleanText(text);
  if (sourceType === "video" && !cleaned) {
    return `I couldn't access captions or a transcript for this video, so I can't accurately summarize what it says.`;
  }

  if (!cleaned) {
    return `Saved from ${new URL(url).hostname}. No readable summary text was found.`;
  }

  if (sourceType === "video") {
    return summarizeVideo(cleaned, title);
  }

  const sentences = splitSentences(cleaned).filter((sentence) => sentence.length > 35);
  if (sentences.length === 0) {
    return trimToWords(cleaned, 35);
  }

  const titleTokens = tokenize(title);
  const frequency = new Map();
  for (const token of tokenize(cleaned)) {
    frequency.set(token, (frequency.get(token) || 0) + 1);
  }

  const scored = sentences.slice(0, 40).map((sentence, index) => {
    const tokens = tokenize(sentence);
    const tokenScore = tokens.reduce((sum, token) => sum + (frequency.get(token) || 0), 0);
    const titleScore = tokens.filter((token) => titleTokens.includes(token)).length * 4;
    const positionScore = Math.max(0, 8 - index);
    return { sentence, score: tokenScore / Math.max(tokens.length, 1) + titleScore + positionScore, index };
  });

  const selected = scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .sort((a, b) => a.index - b.index)
    .map((item) => simplifySentence(item.sentence, title));

  return trimToWords(selected.join(" "), 35);
}

function summarizeVideo(text, title) {
  const sentences = splitMeaningfulVideoSentences(text)
    .filter((sentence) => sentence.length > 25 && !isLowValueVideoSentence(sentence));

  if (sentences.length === 0) {
    return `I couldn't access captions or a transcript for this video, so I can't accurately summarize what it says.`;
  }

  const titleTokens = tokenize(title);
  const actionWords = [
    "add", "apply", "baking", "brush", "clean", "cleaning", "dry", "dust", "powder",
    "remove", "rinse", "rub", "scrub", "shake", "soap", "spray", "stain", "vacuum",
    "wash", "water", "wipe"
  ];

  const scored = sentences.slice(0, 80).map((sentence, index) => {
    const tokens = tokenize(sentence);
    const actionScore = actionWords.filter((word) => tokens.includes(stemToken(word))).length * 5;
    const titleScore = tokens.filter((token) => titleTokens.includes(token)).length * 2;
    const positionScore = Math.max(0, 8 - index);
    return { sentence: simplifySentence(sentence, title), score: actionScore + titleScore + positionScore, index };
  });

  const selected = scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .sort((a, b) => a.index - b.index)
    .map((item) => item.sentence);

  return trimToWords(selected.join(" "), 55);
}

function splitMeaningfulVideoSentences(text) {
  const sentences = splitSentences(text);
  if (sentences.length > 1) return sentences;

  const words = cleanText(text).split(" ");
  const chunks = [];
  for (let index = 0; index < words.length; index += 22) {
    chunks.push(words.slice(index, index + 28).join(" "));
  }
  return chunks;
}

function isLowValueVideoSentence(sentence) {
  return /\b(join my|patreon|patron-exclusive|pdf cleaning guides|what's included|checkout|discount code|minimum of \$?\d+ spend|cleanthatup|subscribe|copyright|privacy policy|terms|youtube|sunday ticket|press copyright|test new features)\b/i.test(sentence);
}

function simplifySentence(sentence, title) {
  const titleText = cleanText(title);
  let simplified = cleanText(sentence);
  if (titleText.length > 4) {
    const titlePrefix = new RegExp(`^${escapeRegExp(titleText)}\\b[:\\s-]*`, "i");
    while (titlePrefix.test(simplified)) {
      simplified = simplified.replace(titlePrefix, "").trim();
    }
  }
  return simplified
    .replace(/\bthis article\b/gi, "This")
    .replace(/\bthis video\b/gi, "This")
    .replace(/\bthis page\b/gi, "This")
    .replace(/\s+/g, " ")
    .trim();
}

function buildSummaryLayers(summary, sourceText, title, sourceType) {
  const cleanSummary = cleanText(summary);
  const sentences = splitSentences(sourceText || cleanSummary).filter((sentence) => !isLowValueVideoSentence(sentence));
  const topSentences = sentences.length ? sentences.slice(0, 5) : [cleanSummary];
  const actionSteps = extractActionSteps(sourceText || cleanSummary);

  return {
    oneSentence: trimToWords(cleanSummary, 28),
    shortRead: trimToWords(topSentences.slice(0, 3).join(" "), 90),
    detailed: trimToWords(topSentences.slice(0, 5).join(" "), 170),
    bullets: topSentences.slice(0, 4).map((sentence) => trimToWords(simplifySentence(sentence, title), 22)),
    expert: buildExpertNote(cleanSummary, sourceType, actionSteps),
    eli5: buildEli5(cleanSummary),
    actionSteps
  };
}

function buildExpertNote(summary, sourceType, actionSteps) {
  if (actionSteps.length) {
    return `The useful part is procedural: ${actionSteps.slice(0, 3).join(" ")}`;
  }
  if (sourceType === "video" && summary.includes("couldn't access")) {
    return "The app needs a readable transcript before it can make evidence-based video notes.";
  }
  return `The main takeaway is: ${trimToWords(summary, 32)}`;
}

function buildEli5(summary) {
  if (summary.includes("couldn't access captions")) {
    return "I could see the video link, but not the words spoken in the video.";
  }
  return `Basically: ${trimToWords(summary, 24)}`;
}

function extractHighlights(text) {
  const sentences = splitSentences(text).filter((sentence) => sentence.length > 25 && !isLowValueVideoSentence(sentence));
  return {
    quotes: sentences.filter((sentence) => /["“”]/.test(sentence)).slice(0, 3).map((sentence) => trimToWords(sentence, 28)),
    stats: sentences.filter((sentence) => /\b\d+[%:$]?\b/.test(sentence)).slice(0, 3).map((sentence) => trimToWords(sentence, 28)),
    actionSteps: extractActionSteps(text),
    recommendations: sentences.filter((sentence) => /\b(should|recommend|best|use|try|avoid|make sure)\b/i.test(sentence)).slice(0, 3).map((sentence) => trimToWords(sentence, 28)),
    warnings: sentences.filter((sentence) => /\b(warning|avoid|risk|danger|do not|don't|never|problem)\b/i.test(sentence)).slice(0, 3).map((sentence) => trimToWords(sentence, 28))
  };
}

function extractActionSteps(text) {
  return splitSentences(text)
    .filter((sentence) => /\b(start|use|add|apply|mix|spray|clean|vacuum|rinse|dry|open|click|compare|check|make|place|let|avoid)\b/i.test(sentence))
    .filter((sentence) => !isLowValueVideoSentence(sentence))
    .slice(0, 5)
    .map((sentence) => trimToWords(sentence, 26));
}

function inferCategory(text) {
  const tokens = tokenize(text);
  const scored = Object.entries(topicGroups).map(([category, words]) => {
    const score = words.reduce((sum, word) => sum + (tokens.includes(stemToken(word)) ? 1 : 0), 0);
    return { category, score };
  }).sort((a, b) => b.score - a.score);
  return scored[0]?.score > 0 ? scored[0].category : "General";
}

function inferTags(text, category) {
  const counts = new Map();
  for (const token of tokenize(text)) {
    if (token.length < 3) continue;
    counts.set(token, (counts.get(token) || 0) + 1);
  }
  const tags = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 7)
    .map(([token]) => token);
  return [category, ...tags].filter(Boolean);
}

function inferSentiment(text) {
  const positive = ["best", "easy", "good", "great", "useful", "clean", "exciting", "recommended"];
  const negative = ["bad", "risk", "problem", "warning", "avoid", "dirty", "failed", "couldn't"];
  const tokens = tokenize(text);
  const score = positive.filter((word) => tokens.includes(stemToken(word))).length - negative.filter((word) => tokens.includes(stemToken(word))).length;
  if (score > 1) return "positive";
  if (score < 0) return "cautious";
  return "neutral";
}

function scoreImportance(text, sourceType, highlights) {
  let score = 45;
  score += Math.min(tokenize(text).length / 8, 25);
  if (sourceType === "video") score += 8;
  score += (highlights.actionSteps?.length || 0) * 4;
  score += (highlights.stats?.length || 0) * 3;
  return Math.max(1, Math.min(99, Math.round(score)));
}

function estimateReadingTime(text) {
  const words = cleanText(text).split(" ").filter(Boolean).length;
  return Math.max(1, Math.ceil(words / 220));
}

function embedText(text) {
  const vector = Array(embeddingDimensions).fill(0);
  const tokens = tokenize(text);
  for (const token of tokens) {
    const index = Math.abs(hashString(token)) % embeddingDimensions;
    vector[index] += 1;
    for (const group of tokenBigrams(token)) {
      vector[Math.abs(hashString(group)) % embeddingDimensions] += 0.35;
    }
  }
  const magnitude = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map((value) => Number((value / magnitude).toFixed(5)));
}

function tokenBigrams(token) {
  const groups = [];
  for (let index = 0; index < token.length - 1; index += 1) {
    groups.push(token.slice(index, index + 2));
  }
  return groups;
}

function cosineSimilarity(left = [], right = []) {
  if (!left.length || !right.length) return 0;
  const length = Math.min(left.length, right.length);
  let dot = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;
  for (let index = 0; index < length; index += 1) {
    dot += left[index] * right[index];
    leftMagnitude += left[index] * left[index];
    rightMagnitude += right[index] * right[index];
  }
  return dot / ((Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude)) || 1);
}

function hashString(value) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0;
  }
  return hash;
}

async function searchMemory(query, userId) {
  const memory = await readMemory();
  const enriched = userSummaries(memory, userId).map(enrichMemoryItem);
  const queryTokens = tokenize(query);
  const queryText = normalizeText(query);
  const queryEmbedding = embedText(queryText);
  const wantsLastMonth = /\blast month\b|\bprevious month\b/i.test(query);
  const since = wantsLastMonth ? new Date(Date.now() - 45 * 24 * 60 * 60 * 1000) : null;

  return enriched
    .map((item) => {
      const haystack = `${item.title} ${item.summary} ${(item.tags || []).join(" ")} ${item.category} ${item.url} ${item.sourceType}`;
      const haystackTokens = tokenize(haystack);
      const overlap = queryTokens.filter((token) => haystackTokens.includes(token)).length;
      const phraseBoost = queryText && normalizeText(haystack).includes(queryText) ? 6 : 0;
      const semanticScore = cosineSimilarity(queryEmbedding, item.embedding || embedText(haystack)) * 10;
      const recencyBoost = since && new Date(item.savedAt) >= since ? 3 : 0;
      const fuzzyBoost = queryTokens.reduce((sum, token) => {
        return sum + (haystackTokens.some((candidate) => candidate.includes(token) || token.includes(candidate)) ? 0.5 : 0);
      }, 0);
      return { item, score: overlap * 2 + phraseBoost + fuzzyBoost + semanticScore + recencyBoost };
    })
    .filter((result) => result.score > 2 || queryTokens.length === 0)
    .sort((a, b) => b.score - a.score || new Date(b.item.savedAt) - new Date(a.item.savedAt))
    .slice(0, 5)
    .map((result) => ({ ...result.item, matchScore: Number(result.score.toFixed(2)) }));
}

function userSummaries(memory, userId) {
  return memory.summaries.filter((item) => item.userId === userId);
}

function answerFromMemory(query, results) {
  if (!results.length) {
    return "I did not find anything in saved memory that matches that.";
  }

  const top = results[0];
  const related = results.slice(1, 3).map((item) => item.title).filter(Boolean);
  const relatedText = related.length ? ` Related memories: ${related.join("; ")}.` : "";
  return `I found this in saved memory: ${top.title}. ${top.summary}${relatedText}`;
}

function buildMemoryGraph(items) {
  const nodes = [];
  const links = [];
  const categories = new Map();

  for (const item of items) {
    if (!categories.has(item.category)) {
      categories.set(item.category, `topic-${slugify(item.category)}`);
      nodes.push({ id: categories.get(item.category), label: item.category, type: "topic", size: 18 });
    }
    nodes.push({ id: item.id, label: item.title, type: item.sourceType, category: item.category, size: 11 });
    links.push({ source: categories.get(item.category), target: item.id, strength: 0.8, label: "category" });
  }

  for (let left = 0; left < items.length; left += 1) {
    for (let right = left + 1; right < items.length; right += 1) {
      const similarity = cosineSimilarity(items[left].embedding, items[right].embedding);
      if (similarity > 0.26 || items[left].category === items[right].category) {
        links.push({
          source: items[left].id,
          target: items[right].id,
          strength: Number(Math.max(similarity, 0.35).toFixed(2)),
          label: "related"
        });
      }
    }
  }

  return { nodes, links };
}

function normalizeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") {
    throw new Error("Please provide a URL.");
  }
  const withProtocol = /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `https://${rawUrl.trim()}`;
  const parsed = new URL(withProtocol);
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Only http and https URLs are supported.");
  }
  return parsed.toString();
}

function safeHostname(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "unknown source";
  }
}

function slugify(value) {
  return normalizeText(value).replace(/\s+/g, "-") || "item";
}

async function signup({ name, email, password }) {
  const cleanEmail = normalizeEmail(email);
  const cleanName = cleanText(name) || cleanEmail.split("@")[0];
  validatePassword(password);

  const users = await readUsers();
  if (users.users.some((user) => user.email === cleanEmail)) {
    throw httpError(409, "An account with that email already exists.");
  }

  const user = {
    id: crypto.randomUUID(),
    name: cleanName,
    email: cleanEmail,
    passwordHash: hashPassword(password),
    createdAt: new Date().toISOString()
  };
  users.users.push(user);
  await writeUsers(users);

  const memory = await readMemory();
  if (users.users.length === 1) {
    memory.summaries = memory.summaries.map((item) => item.userId ? item : { ...item, userId: user.id });
    await writeMemory(memory);
  }

  return { user, sessionId: await createSession(user.id) };
}

async function login({ email, password }) {
  const cleanEmail = normalizeEmail(email);
  const users = await readUsers();
  const user = users.users.find((candidate) => candidate.email === cleanEmail);
  if (!user || !verifyPassword(password || "", user.passwordHash)) {
    throw httpError(401, "Email or password is incorrect.");
  }
  return { user, sessionId: await createSession(user.id) };
}

async function logout(req) {
  const sessionId = parseCookies(req).session;
  if (!sessionId) return;
  const sessions = await readSessions();
  sessions.sessions = sessions.sessions.filter((session) => session.id !== sessionId);
  await writeSessions(sessions);
}

async function getCurrentUser(req) {
  const sessionId = parseCookies(req).session;
  if (!sessionId) return null;

  const sessions = await readSessions();
  const session = sessions.sessions.find((candidate) => candidate.id === sessionId && new Date(candidate.expiresAt) > new Date());
  if (!session) return null;

  const users = await readUsers();
  return users.users.find((user) => user.id === session.userId) || null;
}

async function requireUser(req) {
  const user = await getCurrentUser(req);
  if (!user) throw httpError(401, "Please sign in to use your memory.");
  return user;
}

async function createSession(userId) {
  const sessions = await readSessions();
  const sessionId = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
  sessions.sessions = sessions.sessions
    .filter((session) => new Date(session.expiresAt) > new Date())
    .concat({ id: sessionId, userId, expiresAt, createdAt: new Date().toISOString() });
  await writeSessions(sessions);
  return sessionId;
}

function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const hash = pbkdf2Sync(password, salt, 120000, 32, "sha256").toString("hex");
  return `pbkdf2$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  const [, salt, hash] = String(stored || "").split("$");
  if (!salt || !hash) return false;
  const candidate = pbkdf2Sync(password, salt, 120000, 32, "sha256");
  const expected = Buffer.from(hash, "hex");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

function validatePassword(password) {
  if (typeof password !== "string" || password.length < 8) {
    throw httpError(400, "Password must be at least 8 characters.");
  }
}

function normalizeEmail(email) {
  const cleanEmail = cleanText(email).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleanEmail)) {
    throw httpError(400, "Please enter a valid email address.");
  }
  return cleanEmail;
}

function publicUser(user) {
  return user ? { id: user.id, name: user.name, email: user.email } : null;
}

function parseCookies(req) {
  return Object.fromEntries(String(req.headers.cookie || "")
    .split(";")
    .map((cookie) => cookie.trim())
    .filter(Boolean)
    .map((cookie) => {
      const separator = cookie.indexOf("=");
      return [cookie.slice(0, separator), decodeURIComponent(cookie.slice(separator + 1))];
    }));
}

function sessionCookie(sessionId) {
  return `session=${encodeURIComponent(sessionId)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${14 * 24 * 60 * 60}`;
}

function expiredSessionCookie() {
  return "session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0";
}

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function getMeta(html, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`<meta[^>]+property=["']${escaped}["'][^>]+content=["']([^"']+)["'][^>]*>`, "i"),
    new RegExp(`<meta[^>]+name=["']${escaped}["'][^>]+content=["']([^"']+)["'][^>]*>`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["'][^>]*>`, "i")
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match) return decodeEntities(match[1]);
  }
  return "";
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchTag(html, tagName) {
  const match = html.match(new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, "i"));
  return match ? tagsToText(match[1]) : "";
}

function tagsToText(value) {
  return decodeEntities(value.replace(/<[^>]+>/g, " "));
}

function decodeEntities(value) {
  return value
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function detectSourceType(url, html) {
  const hostname = new URL(url).hostname.replace(/^www\./, "");
  if (hostname.includes("youtube.com") || hostname.includes("youtu.be") || html.includes("og:video")) return "video";
  if (hostname.includes("podcasts") || html.includes("audio/")) return "audio";
  return "article";
}

function isYouTubeUrl(url) {
  const hostname = new URL(url).hostname.replace(/^www\./, "");
  return hostname === "youtube.com" || hostname === "m.youtube.com" || hostname === "youtu.be";
}

function splitSentences(text) {
  return text.match(/[^.!?]+[.!?]+["')\]]?|[^.!?]+$/g)?.map((sentence) => cleanText(sentence)) || [];
}

function tokenize(value) {
  return normalizeText(value)
    .split(" ")
    .map(stemToken)
    .filter((token) => token.length > 1 && !stopWords.has(token));
}

function stemToken(token) {
  return token.replace(/(ingly|edly|ing|ers|ies|ied|ed|es|s)$/i, "");
}

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanText(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim();
}

function trimToWords(value, maxWords) {
  const words = cleanText(value).split(" ");
  return words.length > maxWords ? `${words.slice(0, maxWords).join(" ")}...` : words.join(" ");
}

async function ensureMemory() {
  await mkdir(dataDir, { recursive: true });
  if (!existsSync(memoryFile)) {
    await writeMemory({ summaries: [] });
  }
}

async function ensureUsers() {
  await mkdir(dataDir, { recursive: true });
  if (!existsSync(usersFile)) {
    await writeUsers({ users: [] });
  }
  if (!existsSync(sessionsFile)) {
    await writeSessions({ sessions: [] });
  }
}

async function readMemory() {
  await ensureMemory();
  return JSON.parse(await readFile(memoryFile, "utf8"));
}

async function writeMemory(memory) {
  await writeFile(memoryFile, `${JSON.stringify(memory, null, 2)}\n`, "utf8");
}

async function readUsers() {
  await ensureUsers();
  return JSON.parse(await readFile(usersFile, "utf8"));
}

async function writeUsers(users) {
  await writeFile(usersFile, `${JSON.stringify(users, null, 2)}\n`, "utf8");
}

async function readSessions() {
  await ensureUsers();
  return JSON.parse(await readFile(sessionsFile, "utf8"));
}

async function writeSessions(sessions) {
  await writeFile(sessionsFile, `${JSON.stringify(sessions, null, 2)}\n`, "utf8");
}

async function readJsonBody(req) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  try {
    return JSON.parse(raw || "{}");
  } catch {
    throw new Error("Request body must be valid JSON.");
  }
}

async function serveStatic(req, res, pathname) {
  const safePath = pathname === "/" ? "/index.html" : pathname;
  const filePath = resolve(publicDir, `.${decodeURIComponent(safePath)}`);
  if (!filePath.startsWith(publicDir)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }

  try {
    const content = await readFile(filePath);
    res.writeHead(200, { "content-type": mimeTypes[extname(filePath)] || "application/octet-stream" });
    return res.end(content);
  } catch {
    res.writeHead(404);
    return res.end("Not found");
  }
}

function sendJson(res, status, payload, headers = {}) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers });
  res.end(JSON.stringify(payload));
}
