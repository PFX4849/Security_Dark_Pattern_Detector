(() => {
  const STATE = {
    enabledAutoScan: true,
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
    },
    scanning: false,
    scannedTexts: new Set(),
    observer: null
  };

  function debounce(fn, delay) {
    let t;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), delay);
    };
  }

  function showToast(message, kind) {
    try {
      let el = document.querySelector('.ai-dp-toast');
      if (!el) {
        el = document.createElement('div');
        el.className = 'ai-dp-toast';
        document.documentElement.appendChild(el);
      }
      el.textContent = String(message || '');
      el.setAttribute('data-kind', kind || 'info');
      el.style.display = 'block';
      clearTimeout(el._hideTimer);
      el._hideTimer = setTimeout(() => {
        el.style.display = 'none';
      }, 3000);
    } catch {}
  }

  function isVisible(el) {
    if (!el || !(el instanceof Element)) return false;
    const cs = window.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return false;
    if (!el.getClientRects || el.getClientRects().length === 0) return false;
    return true;
  }

  function shouldSkipNode(node) {
    if (!node || !node.parentElement) return true;
    const p = node.parentElement;
    const tag = p.tagName;
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT") return true;
    if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT") return true;
    if (!isVisible(p)) return true;
    if (p.closest(".ai-dp-highlight")) return true;
    return false;
  }

  function collectCandidateTextNodes(root) {
    const walker = document.createTreeWalker(root || document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        if (shouldSkipNode(node)) return NodeFilter.FILTER_REJECT;
        const text = node.nodeValue || "";
        const norm = text.replace(/\s+/g, " ").trim();
        if (norm.length < 6 || norm.length > 400) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    const nodes = [];
    let n;
    while ((n = walker.nextNode())) {
      nodes.push(n);
    }
    return nodes;
  }

  function uniqueTextsFromNodes(nodes, limit = 60) {
    const unique = [];
    const seen = new Set();
    for (const node of nodes) {
      const text = (node.nodeValue || "").replace(/\s+/g, " ").trim();
      if (!text) continue;
      const key = text.toLowerCase();
      if (STATE.scannedTexts.has(key)) continue;
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push({ node, text });
      if (unique.length >= limit) break;
    }
    return unique;
  }

  function markScanned(texts) {
    for (const t of texts) STATE.scannedTexts.add(t.toLowerCase());
  }

  function createHighlightSpan(category, explanation, innerText) {
    const span = document.createElement("span");
    span.className = `ai-dp-highlight ai-dp-${category}`;
    span.setAttribute("data-category", category);
    span.setAttribute("data-explanation", explanation || "");
    const tooltip = document.createElement("span");
    tooltip.className = "ai-dp-tooltip";
    tooltip.textContent = explanation || category;
    span.textContent = innerText;
    span.appendChild(tooltip);
    return span;
  }

  function wrapSubstringInTextNode(textNode, matchText, category, explanation) {
    if (!textNode || !textNode.parentNode) return false;
    const raw = textNode.nodeValue || "";
    const source = raw.toLowerCase();
    const needle = (matchText || "").toLowerCase();
    let start = source.indexOf(needle);
    if (start === -1 || needle.length === 0) return false;

    try {
      const before = textNode.splitText(start);
      const after = before.splitText(needle.length);
      const highlight = createHighlightSpan(category, explanation, before.nodeValue);
      before.parentNode.replaceChild(highlight, before);
      return true;
    } catch {
      return false;
    }
  }

  function highlightNodeByMatches(node, matches) {
    if (!matches || matches.length === 0) return;
    const m = matches[0];
    const ok = wrapSubstringInTextNode(node, m.text, m.category, m.explanation);
    if (!ok) {
      try {
        const fallback = createHighlightSpan(m.category, m.explanation, node.nodeValue || "");
        if (node.parentNode) {
          node.parentNode.replaceChild(fallback, node);
        }
      } catch {}
    }
  }

  async function classifyTexts(texts) {
    try {
      const resp = await chrome.runtime.sendMessage({
        type: "classifyTexts",
        texts,
        categoriesEnabled: STATE.categoriesEnabled
      });
      return resp;
    } catch (e) {
      return { error: String(e) };
    }
  }

  async function scanPage(root, source) {
    if (STATE.scanning) return;
    STATE.scanning = true;
    try {
      const nodes = collectCandidateTextNodes(root);
      const limit = source === 'manual' ? 40 : 30;
      const items = uniqueTextsFromNodes(nodes, limit);
      if (items.length === 0) return;

      const texts = items.map((i) => i.text);
      const { error, results } = await classifyTexts(texts);
      if (error) {
        if (source === 'manual') {
          showToast('Dark Pattern Detector: ' + error, 'error');
        }
        return;
      }

      markScanned(texts);

      let totalHighlights = 0;
      for (let i = 0; i < items.length; i++) {
        const node = items[i].node;
        const res = results?.[i];
        if (!node?.isConnected || !res || !res.is_dark_pattern) continue;
        const highlights = Array.isArray(res.highlights) ? res.highlights : [];
        if (highlights.length === 0) continue;
        highlightNodeByMatches(node, highlights);
        totalHighlights += highlights.length;
      }
      if (source === 'manual') {
        if (totalHighlights === 0) {
          showToast('No dark patterns detected on this page.', 'info');
        } else {
          showToast(`Found ${totalHighlights} highlight(s). Open popup → Summarize.`, 'info');
        }
      }
    } finally {
      STATE.scanning = false;
    }
  }

  const debouncedScanAdded = debounce((root) => {
    if (STATE.enabledAutoScan) scanPage(root, 'auto');
  }, 800);

  function watchMutations() {
    if (STATE.observer) return;
    STATE.observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === "childList" && (m.addedNodes?.length || 0) > 0) {
          for (const n of m.addedNodes) {
            if (n.nodeType === Node.ELEMENT_NODE) {
              debouncedScanAdded(n);
            }
          }
        }
      }
    });
    STATE.observer.observe(document.documentElement, {
      childList: true,
      subtree: true
    });
  }

  function listenForCommands() {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (message?.type === "scan-once") {
        scanPage(document.body, 'manual').then(() => sendResponse({ ok: true }));
        return true;
      }
      if (message?.type === "toggle-auto") {
        STATE.enabledAutoScan = Boolean(message.enabled);
        sendResponse({ ok: true, enabled: STATE.enabledAutoScan });
        return true;
      }
      if (message?.type === "ping") {
        sendResponse({ ok: true });
        return true;
      }
      if (message?.type === "getPageMetrics") {
        try {
          const dpr = window.devicePixelRatio || 1;
          const vpW = document.documentElement.clientWidth;
          const vpH = document.documentElement.clientHeight;
          const totalH = Math.max(
            document.documentElement.scrollHeight,
            document.body ? document.body.scrollHeight : 0
          );
          sendResponse({ ok: true, dpr, viewportWidth: vpW, viewportHeight: vpH, totalHeight: totalH, scrollY: window.scrollY || 0 });
        } catch (e) {
          sendResponse({ ok: false, error: String(e) });
        }
        return true;
      }
      if (message?.type === "scrollTo") {
        try {
          const y = Math.max(0, Number(message.y) || 0);
          window.scrollTo(0, y);
          sendResponse({ ok: true, y: window.scrollY || 0 });
        } catch (e) {
          sendResponse({ ok: false, error: String(e) });
        }
        return true;
      }
      if (message?.type === "getSummary") {
        try {
          const nodes = Array.from(document.querySelectorAll('.ai-dp-highlight'));
          const total = nodes.length;
          const byCat = new Map();
          const examplesByCat = new Map();
          for (const el of nodes) {
            const cat = el.getAttribute('data-category') || 'unknown';
            byCat.set(cat, (byCat.get(cat) || 0) + 1);
            const ex = (el.childNodes[0]?.textContent || '').replace(/\s+/g, ' ').trim();
            if (ex) {
              const arr = examplesByCat.get(cat) || [];
              if (arr.length < 3) {
                arr.push(ex);
                examplesByCat.set(cat, arr);
              }
            }
          }
          const categories = Array.from(byCat.entries()).map(([name, count]) => ({
            name,
            count,
            examples: examplesByCat.get(name) || []
          })).sort((a, b) => b.count - a.count);
          sendResponse({ ok: true, total, categories });
        } catch (e) {
          sendResponse({ ok: false, error: String(e) });
        }
        return true;
      }
      return false;
    });
  }

  async function init() {
    try {
      const { settings } = await chrome.runtime.sendMessage({ type: "getSettings" });
      STATE.enabledAutoScan = Boolean(settings?.enabledAutoScan);
      STATE.categoriesEnabled = settings?.categoriesEnabled || STATE.categoriesEnabled;
    } catch {}

    listenForCommands();
    watchMutations();
    if (STATE.enabledAutoScan) scanPage(document.body, 'auto');
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();