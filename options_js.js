async function loadSettings() {
  const resp = await chrome.runtime.sendMessage({ type: "getSettings" });
  return resp?.settings || {};
}

async function saveSettings(partial) {
  const resp = await chrome.runtime.sendMessage({ type: "setSettings", partial });
  return resp?.settings || {};
}

function $(id) {
  return document.getElementById(id);
}

function setModelOptions(provider, currentValue) {
  const model = $("model");
  model.innerHTML = "";
  if (provider === "google") {
    chrome.runtime.sendMessage({ type: "listGeminiModels" }, (res) => {
      const models = (res && Array.isArray(res.models)) ? res.models : [];
      const toUse = models.length ? models : ["gemini-1.5-flash", "gemini-1.5-pro"];
      for (const name of toUse) {
        const el = document.createElement("option");
        el.value = name;
        el.textContent = name + (name.includes("flash") ? " (recommended)" : "");
        model.appendChild(el);
      }
      if (currentValue && toUse.includes(currentValue)) model.value = currentValue;
      else model.value = toUse[0];
    });
  } else {
    const opts = [
      { v: "gpt-4o-mini", l: "gpt-4o-mini (recommended)" },
      { v: "gpt-4o", l: "gpt-4o" }
    ];
    for (const o of opts) {
      const el = document.createElement("option");
      el.value = o.v;
      el.textContent = o.l;
      model.appendChild(el);
    }
    if (currentValue && opts.some((o) => o.v === currentValue)) {
      model.value = currentValue;
    } else {
      model.value = opts[0].v;
    }
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  const apiKey = $("apiKey");
  const toggleKey = $("toggleKey");
  const provider = $("provider");
  const model = $("model");
  const save = $("save");
  const test = $("test");
  const status = $("status");
  
  const catIds = [
    "urgency", "scarcity", "confirm_shaming", "hidden_costs",
    "social_proof", "misdirection", "obstruction", "nagging",
    "forced_continuity", "trick_questions", "preselection", "bait_and_switch"
  ];

  const settings = await loadSettings();
  provider.value = settings.provider || "openai";
  setModelOptions(provider.value, settings.model || (provider.value === "google" ? "gemini-1.5-flash" : "gpt-4o-mini"));
  apiKey.value = provider.value === "google" ? (settings.googleGeminiApiKey || "") : (settings.openaiApiKey || "");
  
  const ce = settings.categoriesEnabled || {};
  for (const id of catIds) {
    const el = $(`cat_${id}`);
    if (el) el.checked = ce[id] !== false;
  }

  toggleKey.addEventListener("click", () => {
    apiKey.type = apiKey.type === "password" ? "text" : "password";
    toggleKey.textContent = apiKey.type === "password" ? "Show" : "Hide";
  });

  provider.addEventListener("change", async () => {
    const s = await loadSettings();
    setModelOptions(provider.value, s.model);
    apiKey.value = provider.value === "google" ? (s.googleGeminiApiKey || "") : (s.openaiApiKey || "");
  });

  save.addEventListener("click", async () => {
    status.textContent = "Saving…";
    status.className = "muted";
    
    const categoriesEnabled = {};
    for (const id of catIds) {
      const el = $(`cat_${id}`);
      if (el) categoriesEnabled[id] = el.checked;
    }
    
    const partial = {
      provider: provider.value,
      model: model.value,
      categoriesEnabled
    };
    
    if (provider.value === "google") {
      partial.googleGeminiApiKey = apiKey.value.trim();
    } else {
      partial.openaiApiKey = apiKey.value.trim();
    }
    
    await saveSettings(partial);
    status.textContent = "Saved ✓";
    status.className = "success";
    setTimeout(() => {
      status.textContent = "";
      status.className = "muted";
    }, 2000);
  });

  test.addEventListener("click", async () => {
    status.textContent = "Testing…";
    status.className = "muted";
    
    const categoriesEnabled = {};
    for (const id of catIds) {
      const el = $(`cat_${id}`);
      if (el) categoriesEnabled[id] = el.checked;
    }
    
    const partial = {
      provider: provider.value,
      model: model.value,
      categoriesEnabled
    };
    
    if (provider.value === "google") {
      partial.googleGeminiApiKey = apiKey.value.trim();
    } else {
      partial.openaiApiKey = apiKey.value.trim();
    }
    
    await saveSettings(partial);
    
    const resp = await chrome.runtime.sendMessage({
      type: "testApiKey",
      model: model.value,
      provider: provider.value
    });
    
    if (resp?.ok) {
      status.textContent = "API key works ✓";
      status.className = "success";
    } else {
      status.textContent = `Error: ${resp?.error || "Unknown"}`;
      status.className = "error";
    }
  });
});