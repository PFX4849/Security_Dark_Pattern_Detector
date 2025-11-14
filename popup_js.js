async function getSettings() {
  const resp = await chrome.runtime.sendMessage({ type: "getSettings" });
  return resp?.settings || {};
}

async function setSettings(partial) {
  const resp = await chrome.runtime.sendMessage({ type: "setSettings", partial });
  return resp?.settings || {};
}

document.addEventListener("DOMContentLoaded", async () => {
  const autoScan = document.getElementById("autoScan");
  const scanNow = document.getElementById("scanNow");
  const apiStatus = document.getElementById("apiStatus");
  const openOptions = document.getElementById("openOptions");
  const scanStatus = document.getElementById("scanStatus");
  const analyzeScreenshot = document.getElementById("analyzeScreenshot");
  const downloadImage = document.getElementById("downloadImage");
  const resultCanvas = document.getElementById("resultCanvas");
  const summarizeBtn = document.getElementById("summarize");
  const summary = document.getElementById("summary");

  const settings = await getSettings();
  autoScan.checked = Boolean(settings.enabledAutoScan);
  const provider = settings.provider || "openai";
  const hasKey = provider === "google" ? Boolean(settings.googleGeminiApiKey) : Boolean(settings.openaiApiKey);
  apiStatus.textContent = hasKey ? "API key: Set ✓" : "API key: Missing";
  scanNow.disabled = !hasKey;

  autoScan.addEventListener("change", async () => {
    const updated = await setSettings({ enabledAutoScan: autoScan.checked });
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tabs?.[0]?.id) {
      try {
        await chrome.tabs.sendMessage(tabs[0].id, {
          type: "toggle-auto",
          enabled: updated.enabledAutoScan
        });
      } catch {}
    }
  });

  scanNow.addEventListener("click", async () => {
    scanNow.disabled = true;
    scanStatus.textContent = "Starting scan…";
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs?.[0];
    
    if (!tab) {
      scanStatus.textContent = "No active tab found.";
      scanNow.disabled = false;
      return;
    }
    
    try {
      const url = new URL(tab.url || "");
      if (url.protocol === "http:" || url.protocol === "https:") {
        const originPattern = url.origin + "/*";
        const hasPerm = await chrome.permissions.contains({ origins: [originPattern] });
        if (!hasPerm) {
          const granted = await chrome.permissions.request({ origins: [originPattern] });
          if (!granted) {
            scanStatus.textContent = "Please allow site access to scan.";
            scanNow.disabled = false;
            return;
          }
        }
      }
    } catch {}
    
    try {
      await chrome.tabs.sendMessage(tab.id, { type: "scan-once" });
      scanStatus.textContent = "Scanning… Look for highlights on the page.";
    } catch (e) {
      try {
        await chrome.scripting.insertCSS({
          target: { tabId: tab.id },
          files: ["styles.css"]
        });
      } catch {}
      
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ["content.js"]
        });
        await chrome.tabs.sendMessage(tab.id, { type: "scan-once" });
        scanStatus.textContent = "Injected script and scanning…";
      } catch (e2) {
        const url = tab.url || "";
        const restricted = url.startsWith("chrome://") || url.startsWith("chrome-extension://") || url.includes("chrome.google.com/webstore");
        if (restricted) {
          scanStatus.textContent = "Cannot scan this page. Try a normal website.";
        } else {
          scanStatus.textContent = "Failed to start scan: " + String(e2);
        }
      }
    }
    
    setTimeout(() => {
      scanNow.disabled = false;
    }, 1000);
  });

  openOptions.addEventListener("click", async (e) => {
    e.preventDefault();
    if (chrome.runtime.openOptionsPage) {
      chrome.runtime.openOptionsPage();
    } else {
      window.open("options.html");
    }
  });

  function renderSummary(data, source) {
    if (!data?.ok) {
      summary.textContent = data?.error || "No summary available.";
      return;
    }
    const total = data.total || 0;
    const categories = Array.isArray(data.categories) ? data.categories : [];
    if (!total) {
      summary.textContent = "No highlights found on this page.";
      return;
    }
    const lines = [];
    lines.push(`${source || "Page"}: ${total} highlight(s)`);
    for (const c of categories) {
      const examples = (c.examples || []).map((t) => `"${t.slice(0, 60)}"`).join(", ");
      lines.push(`• ${c.name}: ${c.count}${examples ? ` — ${examples}` : ""}`);
    }
    summary.textContent = lines.join("\n");
  }

  summarizeBtn.addEventListener("click", async () => {
    summary.textContent = "Summarizing…";
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs?.[0];
    
    if (!tab) {
      summary.textContent = "No active tab.";
      return;
    }
    
    try {
      const url = new URL(tab.url || "");
      if (url.protocol === "http:" || url.protocol === "https:") {
        const originPattern = url.origin + "/*";
        const hasPerm = await chrome.permissions.contains({ origins: [originPattern] });
        if (!hasPerm) {
          const granted = await chrome.permissions.request({ origins: [originPattern] });
          if (!granted) {
            summary.textContent = "Please allow site access first.";
            return;
          }
        }
      }
    } catch {}
    
    try {
      await chrome.tabs.sendMessage(tab.id, { type: "ping" });
    } catch {
      try {
        await chrome.scripting.insertCSS({
          target: { tabId: tab.id },
          files: ["styles.css"]
        });
      } catch {}
      
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ["content.js"]
        });
      } catch {}
    }
    
    try {
      const data = await chrome.tabs.sendMessage(tab.id, { type: "getSummary" });
      renderSummary(data, "Highlights");
    } catch (e) {
      summary.textContent = "Error: " + String(e);
    }
  });

  async function ensureOriginAccess(tab) {
    try {
      const url = new URL(tab?.url || "");
      if (url.protocol === "http:" || url.protocol === "https:") {
        const originPattern = url.origin + "/*";
        const hasPerm = await chrome.permissions.contains({ origins: [originPattern] });
        if (!hasPerm) {
          const granted = await chrome.permissions.request({ origins: [originPattern] });
          if (!granted) return { ok: false };
        }
      }
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  async function captureFullPage(tab) {
    const perm = await ensureOriginAccess(tab);
    if (!perm.ok) throw new Error("Site access not granted.");
    
    try {
      await chrome.tabs.sendMessage(tab.id, { type: "ping" });
    } catch {
      try {
        await chrome.scripting.insertCSS({
          target: { tabId: tab.id },
          files: ["styles.css"]
        });
      } catch {}
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["content.js"]
      });
    }
    
    const m = await chrome.tabs.sendMessage(tab.id, { type: "getPageMetrics" });
    if (!m?.ok) throw new Error("Could not read page metrics.");
    
    const { viewportWidth, viewportHeight, totalHeight, dpr } = m;
    const step = viewportHeight;
    const segments = Math.max(1, Math.ceil(totalHeight / step));
    const images = [];
    
    for (let i = 0; i < segments; i++) {
      const y = Math.min(i * step, Math.max(0, totalHeight - step));
      await chrome.tabs.sendMessage(tab.id, { type: "scrollTo", y });
      await new Promise(r => setTimeout(r, 400));
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
      images.push({ dataUrl, y });
    }
    
    return { images, viewportWidth, viewportHeight, totalHeight, dpr };
  }

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = url;
    });
  }

  async function stitchImages(data) {
    const { images, viewportWidth, viewportHeight, totalHeight, dpr } = data;
    const maxDim = 1600;
    const fullW = viewportWidth * dpr;
    const fullH = Math.round(totalHeight * dpr);
    const scale = Math.min(1, maxDim / Math.max(fullW, fullH));
    const outW = Math.round(fullW * scale);
    const outH = Math.round(fullH * scale);

    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");

    for (const seg of images) {
      const img = await loadImage(seg.dataUrl);
      const srcW = img.width;
      const srcH = img.height;
      const destY = Math.round(seg.y * dpr * scale);
      const destH = Math.round(viewportHeight * dpr * scale);
      const destW = Math.round(viewportWidth * dpr * scale);
      ctx.drawImage(img, 0, 0, srcW, srcH, 0, destY, destW, destH);
    }
    
    return { canvas, scale, outW, outH };
  }

  function drawFindingsOnCanvas(canvas, findings) {
    const ctx = canvas.getContext("2d");
    ctx.save();
    ctx.lineWidth = 3;
    
    for (const f of findings) {
      const [x, y, w, h] = Array.isArray(f.bbox) ? f.bbox : [];
      if ([x, y, w, h].some(v => typeof v !== "number")) continue;
      
      ctx.strokeStyle = "#e11d48";
      ctx.fillStyle = "rgba(225,29,72,0.15)";
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.fill();
      ctx.stroke();
      
      if (f.category) {
        const label = `${f.category}${typeof f.confidence === "number" ? ` ${Math.round(f.confidence * 100)}%` : ""}`;
        ctx.font = "16px system-ui, -apple-system, Segoe UI, Roboto, Arial";
        const textW = ctx.measureText(label).width + 10;
        ctx.fillStyle = "#e11d48";
        ctx.fillRect(x, Math.max(0, y - 22), textW, 20);
        ctx.fillStyle = "#fff";
        ctx.fillText(label, x + 5, Math.max(14, y - 6));
      }
    }
    ctx.restore();
  }

  analyzeScreenshot.addEventListener("click", async () => {
    downloadImage.style.display = "none";
    resultCanvas.style.display = "none";
    scanStatus.textContent = "Capturing page…";
    analyzeScreenshot.disabled = true;
    
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs?.[0];
    
    if (!tab) {
      scanStatus.textContent = "No active tab.";
      analyzeScreenshot.disabled = false;
      return;
    }
    
    try {
      const cap = await captureFullPage(tab);
      scanStatus.textContent = "Stitching…";
      const { canvas, outW, outH } = await stitchImages(cap);
      
      scanStatus.textContent = "Analyzing with Gemini…";
      const dataUrl = canvas.toDataURL("image/png");
      const res = await chrome.runtime.sendMessage({
        type: "analyzeImage",
        imageDataUrl: dataUrl
      });
      
      if (!res?.ok) {
        scanStatus.textContent = res?.error || "Analysis failed.";
        analyzeScreenshot.disabled = false;
        return;
      }
      
      const findings = Array.isArray(res.result?.findings) ? res.result.findings : [];
      drawFindingsOnCanvas(canvas, findings);
      
      resultCanvas.width = outW;
      resultCanvas.height = outH;
      const rctx = resultCanvas.getContext("2d");
      rctx.clearRect(0, 0, outW, outH);
      rctx.drawImage(canvas, 0, 0);
      resultCanvas.style.display = "block";
      
      const finalUrl = resultCanvas.toDataURL("image/png");
      downloadImage.href = finalUrl;
      downloadImage.style.display = "inline";
      
      scanStatus.textContent = findings.length ? `Found ${findings.length} region(s).` : "No regions detected.";
      
      const counts = new Map();
      for (const f of findings) {
        const cat = f.category || "unknown";
        counts.set(cat, (counts.get(cat) || 0) + 1);
      }
      const categories = Array.from(counts.entries())
        .map(([name, count]) => ({ name, count, examples: [] }))
        .sort((a, b) => b.count - a.count);
      renderSummary({ ok: true, total: findings.length, categories }, "Screenshot");
    } catch (e) {
      scanStatus.textContent = "Failed: " + String(e?.message || e);
    } finally {
      analyzeScreenshot.disabled = false;
    }
  });
});