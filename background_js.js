const DEFAULT_SETTINGS = {
  enabledAutoScan: true,
  provider: "openai",
  model: "gpt-4o-mini",
  categoriesEnabled: {
    urgency: true,
    scarcity: true,
    confirm_shaming: true,
    hidden_costs: true,
    social_proof: true,
    misdirection: true,
    obstruction: true,
    nagging: true,
    forced_continuity: true,
    trick_questions: true,
    preselection: true,
    bait_and_switch: true
  }
};

async function getSettings() {
  const stored = await chrome.storage.local.get({
    openaiApiKey: "",
    googleGeminiApiKey: "",
    enabledAutoScan: DEFAULT_SETTINGS.enabledAutoScan,
    provider: DEFAULT_SETTINGS.provider,
    model: DEFAULT_SETTINGS.model,
    categoriesEnabled: DEFAULT_SETTINGS.categoriesEnabled
  });
  return stored;
}

async function setSettings(partial) {
  await chrome.storage.local.set(partial);
  return getSettings();
}

function buildSystemPrompt(categories) {
  const allowed = Object.keys(categories).filter((k) => categories[k]);
  const categoriesList = allowed.join(", ");
  return (
    "You are a precise web UX auditor that detects manipulative dark patterns in website copy. " +
    "Allowed categories: " + categoriesList + ". Only use these categories. Respond with strict JSON only. " +
    "JSON schema: {\n" +
    "  is_dark_pattern: boolean,\n" +
    "  categories: array of strings from [" + categoriesList + "],\n" +
    "  confidence: number (0 to 1),\n" +
    "  highlights: [ { text: string, category: string, explanation: string } ]\n" +
    "}.\n" +
    "Rules:\n" +
    "- If no manipulation, set is_dark_pattern=false and use empty arrays.\n" +
    "- highlights[].text must be exact substrings from the input.\n" +
    "- Keep explanations under 140 characters.\n"
  );
}

async function classifyOneTextOpenAI({ apiKey, model, text, categoriesEnabled }) {
  const url = "https://api.openai.com/v1/chat/completions";
  const systemPrompt = buildSystemPrompt(categoriesEnabled);
  const userPayload = {
    text,
    categories: Object.keys(categoriesEnabled).filter((k) => categoriesEnabled[k])
  };
  const body = {
    model,
    temperature: 0,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: JSON.stringify(userPayload) }
    ]
  };

  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify(body)
  });

  if (!resp.ok) {
    const txt = await resp.text().catch(() => "");
    throw new Error(`OpenAI API error: ${resp.status} ${txt}`);
  }

  const data = await resp.json();
  const content = data?.choices?.[0]?.message?.content?.trim() || "";
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch (e) {
    parsed = {
      is_dark_pattern: false,
      categories: [],
      confidence: 0,
      highlights: []
    };
  }
  return parsed;
}

function buildImagePrompt(categories) {
  const allowed = Object.keys(categories).filter((k) => categories[k]).join(", ");
  return (
    "You are a web UX auditor. Analyze this webpage screenshot and detect dark patterns. " +
    "Allowed categories: " + allowed + ". Return ONLY valid JSON. " +
    "JSON schema: {\n" +
    "  findings: [\n" +
    "    { bbox: [x, y, width, height], category: string, explanation: string, confidence: number }\n" +
    "  ]\n" +
    "}.\n" +
    "Rules:\n" +
    "- bbox coordinates are pixels (origin top-left).\n" +
    "- Keep explanations under 140 characters.\n" +
    "- If nothing found, return { findings: [] }.\n"
  );
}

async function analyzeImageGemini({ apiKey, model, base64Png, categoriesEnabled }) {
  const prompt = buildImagePrompt(categoriesEnabled);
  
  async function call(version, modelName) {
    const url = `https://generativelanguage.googleapis.com/${version}/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const body = {
      contents: [
        {
          role: "user",
          parts: [
            { text: prompt },
            { inline_data: { mime_type: "image/png", data: base64Png } }
          ]
        }
      ],
      generationConfig: { temperature: 0 }
    };
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    return resp;
  }
  
  let resp = await call("v1", model);
  if (!resp.ok && (resp.status === 404 || resp.status === 400)) {
    resp = await call("v1beta", model);
  }
  if (!resp.ok) {
    const txt = await resp.text().catch(() => "");
    throw new Error(`Gemini error: ${resp.status} ${txt}`);
  }
  
  const data = await resp.json();
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const textOut = parts.map((p) => p?.text || "").join("").trim();
  let parsed;
  try {
    const cleaned = textOut.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim();
    parsed = JSON.parse(cleaned || "{}");
  } catch {
    parsed = { findings: [] };
  }
  if (!Array.isArray(parsed.findings)) parsed.findings = [];
  return parsed;
}

async function classifyOneTextGoogle({ apiKey, model, text, categoriesEnabled }) {
  const systemPrompt = buildSystemPrompt(categoriesEnabled);
  const userPayload = {
    text,
    categories: Object.keys(categoriesEnabled).filter((k) => categoriesEnabled[k])
  };
  
  const makeBody = () => ({
    contents: [
      {
        role: "user",
        parts: [
          { text: systemPrompt },
          { text: JSON.stringify(userPayload) }
        ]
      }
    ],
    generationConfig: { temperature: 0 }
  });

  async function googleCall(version, modelName) {
    const url = `https://generativelanguage.googleapis.com/${version}/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(makeBody())
    });
    return resp;
  }

  let resp = await googleCall("v1", model);
  if (!resp.ok && (resp.status === 404 || resp.status === 400)) {
    resp = await googleCall("v1beta", model);
  }
  if (!resp.ok) {
    const txt = await resp.text().catch(() => "");
    throw new Error(`Gemini API error: ${resp.status} ${txt}`);
  }

  const data = await resp.json();
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const textOut = parts.map((p) => p?.text || "").join("").trim();
  let parsed;
  try {
    const cleaned = textOut.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim();
    parsed = JSON.parse(cleaned || "{}");
  } catch (e) {
    parsed = {
      is_dark_pattern: false,
      categories: [],
      confidence: 0,
      highlights: []
    };
  }
  return parsed;
}

function createRateLimiter(maxPerInterval, intervalMs) {
  const timestamps = [];
  function prune(now) {
    const cutoff = now - intervalMs;
    while (timestamps.length && timestamps[0] <= cutoff) timestamps.shift();
  }
  return function waitForSlot() {
    return new Promise((resolve) => {
      const trySchedule = () => {
        const now = Date.now();
        prune(now);
        if (timestamps.length < maxPerInterval) {
          timestamps.push(now);
          resolve();
        } else {
          const waitMs = Math.max(20, intervalMs - (now - timestamps[0]));
          setTimeout(trySchedule, waitMs);
        }
      };
      trySchedule();
    });
  };
}

const waitRateLimitSlot = createRateLimiter(50, 60000);

async function classifyBatch(texts, categoriesEnabled, modelOverride) {
  const { provider, openaiApiKey, googleGeminiApiKey, model } = await getSettings();
  const useModel = modelOverride || model || DEFAULT_SETTINGS.model;
  const apiKey = provider === "google" ? googleGeminiApiKey : openaiApiKey;
  
  if (!apiKey) {
    return { error: provider === "google" ? "GOOGLE_API_KEY_MISSING" : "OPENAI_API_KEY_MISSING" };
  }
  
  const results = [];
  for (const text of texts) {
    try {
      await waitRateLimitSlot();
      let result;
      if (provider === "google") {
        result = await classifyOneTextGoogle({ apiKey, model: useModel, text, categoriesEnabled });
      } else {
        result = await classifyOneTextOpenAI({ apiKey, model: useModel, text, categoriesEnabled });
      }
      results.push(result);
    } catch (e) {
      results.push({
        is_dark_pattern: false,
        categories: [],
        confidence: 0,
        highlights: [],
        error: String(e?.message || e)
      });
    }
  }
  
  return { results };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    if (message?.type === "getSettings") {
      const settings = await getSettings();
      sendResponse({ settings });
      return;
    }

    if (message?.type === "setSettings") {
      const updated = await setSettings(message.partial || {});
      sendResponse({ settings: updated });
      return;
    }

    if (message?.type === "listGeminiModels") {
      const { googleGeminiApiKey } = await getSettings();
      if (!googleGeminiApiKey) {
        sendResponse({ models: [] });
        return;
      }
      try {
        const url = `https://generativelanguage.googleapis.com/v1/models?key=${encodeURIComponent(googleGeminiApiKey)}`;
        const r = await fetch(url);
        if (!r.ok) {
          sendResponse({ models: ["gemini-1.5-flash", "gemini-1.5-pro"] });
          return;
        }
        const data = await r.json();
        const models = (Array.isArray(data?.models) ? data.models : [])
          .filter((m) => {
            const methods = m?.supportedGenerationMethods || [];
            return Array.isArray(methods) && methods.includes("generateContent");
          })
          .map((m) => m.name?.split("/").pop())
          .filter(Boolean);
        sendResponse({ models: models.length ? models : ["gemini-1.5-flash", "gemini-1.5-pro"] });
      } catch {
        sendResponse({ models: ["gemini-1.5-flash", "gemini-1.5-pro"] });
      }
      return;
    }

    if (message?.type === "testApiKey") {
      const { provider, openaiApiKey, googleGeminiApiKey } = await getSettings();
      const useProvider = message.provider || provider || "openai";
      const apiKey = useProvider === "google" ? googleGeminiApiKey : openaiApiKey;
      if (!apiKey) {
        sendResponse({ ok: false, error: "No API key set for selected provider" });
        return;
      }
      try {
        const text = "Limited-time offer! Only 3 left, buy now!";
        const model = message.model || DEFAULT_SETTINGS.model;
        const categoriesEnabled = DEFAULT_SETTINGS.categoriesEnabled;
        const result = useProvider === "google"
          ? await classifyOneTextGoogle({ apiKey, model, text, categoriesEnabled })
          : await classifyOneTextOpenAI({ apiKey, model, text, categoriesEnabled });
        sendResponse({ ok: true, sample: result });
      } catch (e) {
        sendResponse({ ok: false, error: String(e?.message || e) });
      }
      return;
    }

    if (message?.type === "classifyTexts") {
      const { categoriesEnabled, model } = await getSettings();
      const useCategories = message.categoriesEnabled || categoriesEnabled || DEFAULT_SETTINGS.categoriesEnabled;
      const out = await classifyBatch(message.texts || [], useCategories, model);
      sendResponse(out);
      return;
    }

    if (message?.type === "analyzeImage") {
      const { provider, googleGeminiApiKey, model, categoriesEnabled } = await getSettings();
      if (provider !== "google") {
        sendResponse({ error: "IMAGE_ANALYSIS_REQUIRES_GEMINI" });
        return;
      }
      if (!googleGeminiApiKey) {
        sendResponse({ error: "GOOGLE_API_KEY_MISSING" });
        return;
      }
      try {
        await waitRateLimitSlot();
        const base64 = (message.imageDataUrl || "").split(",")[1] || "";
        const res = await analyzeImageGemini({
          apiKey: googleGeminiApiKey,
          model: message.model || model,
          base64Png: base64,
          categoriesEnabled: categoriesEnabled || DEFAULT_SETTINGS.categoriesEnabled
        });
        sendResponse({ ok: true, result: res });
      } catch (e) {
        sendResponse({ ok: false, error: String(e?.message || e) });
      }
      return;
    }

    sendResponse({ error: "UNKNOWN_MESSAGE" });
  })();
  return true;
});