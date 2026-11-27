// Command Center page script, part 7b: attachments (composer chips, uploads, names in sent messages). Ordered classic scripts share one scope.
  "use strict";
  // The server keeps the original name beside each stored path (imageNames, fileNames: server/main/attachment-metadata.ts). It refuses a name
  // with control or direction characters or over 120 characters, so the page cleans the name before it goes out instead of losing the message.
  function attachmentLabel(name, fallback) {
    const clean = String(name ?? "").replace(/[\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]/gu, "").trim().slice(0, 120).replace(/[\uD800-\uDBFF]$/, "").trim();
    return clean || fallback;
  }
  // The paths and their names for a chat or steer message: each names list matches its paths one to one.
  function attachmentPayload(items) {
    const images = items.filter((item) => item.kind === "image"), files = items.filter((item) => item.kind === "file");
    return {
      ...(images.length ? { images: images.map((item) => item.path), imageNames: images.map((item) => attachmentLabel(item.name, "Image")) } : {}),
      ...(files.length ? { files: files.map((item) => item.path), fileNames: files.map((item) => attachmentLabel(item.name, "File")) } : {}),
    };
  }
  // A picture must decode before it is used: broken bytes are refused here instead of being sent. decode() rejects a damaged image that onload can still accept.
  function decodes(src) {
    return new Promise((resolve) => {
      const probe = new Image();
      probe.src = src;
      probe.decode().then(() => resolve(probe.naturalWidth > 0), () => resolve(false));
    });
  }
  // The server's upload refusals (server/main/http.ts) in plain words; anything else is shown as the server said it.
  async function uploadRefusal(response, kind) {
    let reason = "";
    try { reason = String((await response.json())?.error ?? ""); } catch { /* no JSON body */ }
    if (response.status === 413) return kind === "image" ? "Too large. Images must be 12 MiB or smaller." : "Too large. Files must be 20 MiB or smaller.";
    if (/do not match the declared image type/i.test(reason)) return "This file is not the picture type its name says. Save it again as PNG, JPEG or WebP.";
    if (/unsupported image type/i.test(reason)) return "Only PNG, JPEG and WebP images can be attached.";
    if (/body is empty/i.test(reason)) return kind === "image" ? "This image is empty." : "This file is empty.";
    if (/unsafe file name/i.test(reason)) return "That file name or file type cannot be attached.";
    return reason ? cap(reason) : `${kind === "image" ? "Image" : "File"} upload failed (${response.status})`;
  }
  function renderAttachments() {
    const tab = currentTab(); const box = $("atts");
    const rows = tab ? attachmentList(tab.id) : [];
    const locked = Boolean(tab && pendingChatByTab.has(tab.id));
    box.innerHTML = rows.map((item) => `<span class="att${item.kind === "file" ? " att-file" : " img"}${item.status === "error" ? " err" : ""}" data-attachment="${esc(item.id)}">${item.kind === "file" || item.status === "error" ? `<span class="file-icon" aria-hidden="true">${esc(item.kind === "file" ? item.extension.slice(1) || "file" : "img")}</span>` : `<img class="thumb" src="${esc(item.previewUrl)}" alt="">`}<span title="${esc(item.name)}">${esc(item.name)}</span>${item.status === "loading" ? `<small>${item.kind === "image" ? "Checking image" : "Loading file"}</small>` : item.status === "error" ? `<small class="att-why">${esc(item.error ?? "Could not load")}</small>` : ""}<button type="button" data-remove-attachment="${esc(item.id)}" aria-label="Remove attachment ${esc(item.name)}" title="Remove attachment">${ICONS.x}</button></span>`).join("");
    if (locked) box.querySelectorAll("[data-remove-attachment]").forEach((button) => { button.disabled = true; });
    box.querySelectorAll("[data-remove-attachment]").forEach((button) => button.addEventListener("click", () => {
      if (pendingChatByTab.has(tab?.id)) return;
      const current = attachmentList(tab?.id); const index = current.findIndex((item) => item.id === button.dataset.removeAttachment);
      if (index < 0) return;
      releaseAttachment(current[index]); current.splice(index, 1); if (!current.length) attachmentsByTab.delete(tab.id);
      renderAttachments(); updateChatLoading(tab.id);
    }));
    box.hidden = rows.length === 0;
  }
  // One upload: read the bytes, post them, keep the stored path. A refusal becomes the chip's own error line, never a silent send.
  function startUpload(item, tabId, post, check) {
    item.promise = (async () => {
      if (check && !(await check())) throw new Error("This image is damaged or is not a picture. Remove it and attach another.");
      if (item.released) return null;
      const bytes = await item.file.arrayBuffer();
      if (item.released) return null;
      const requestId = newRequestId(); item.requestId = requestId;
      const uploadName = item.name.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "");
      const response = await post(bytes, { "X-Request-Id": requestId, "X-File-Name": encodeURIComponent(uploadName) });
      if (!response.ok) throw new Error(await uploadRefusal(response, item.kind));
      const result = await response.json();
      if (typeof result.path !== "string") throw new Error(`${item.kind === "image" ? "Image" : "File"} upload returned no path`);
      if (item.released) return null;
      item.path = result.path; if (typeof result.name === "string" && result.name) item.name = result.name; item.file = null; item.status = "ready";
      return result.path;
    })().catch((error) => {
      if (!item.released) { item.status = "error"; item.error = error?.message ?? "Could not load that attachment"; item.file = null; showToast(item.error); }
      return null;
    }).finally(() => {
      updateChatLoading(tabId);
      if (currentTab()?.id === tabId) renderAttachments();
    });
    renderAttachments(); updateChatLoading(tabId);
  }
  function addImageAttachment(file, tabId = currentTab()?.id) {
    if (!tabId || !findTab(tabId)) return;
    if (pendingChatByTab.has(tabId)) return;
    if (!/^image\/(?:png|jpeg|webp)$/.test(file?.type ?? "")) { showToast("Only PNG, JPEG and WebP images can be attached"); return; }
    if (file.size > 12 * 1024 * 1024) { showToast("Images must be 12 MiB or smaller"); return; }
    if (attachmentList(tabId).filter((item) => item.kind === "image").length >= MAX_IMAGES) { showToast(`Attach up to ${MAX_IMAGES} images per message`); return; }
    const item = { id: `attachment-${Date.now()}-${Math.random()}`, kind: "image", name: file.name || "Image", extension: "image", file, previewUrl: URL.createObjectURL(file), path: "", status: "loading", promise: null, released: false };
    const list = attachmentList(tabId); list.push(item); attachmentsByTab.set(tabId, list);
    // The browser decodes the picture first: only a picture that decodes is uploaded (the server checks the first bytes only).
    startUpload(item, tabId, async (body, headers) => await keyedFetch("/api/paste-image", { method: "POST", headers: { "Content-Type": file.type, ...headers }, body }), () => decodes(item.previewUrl));
  }
  function fileExtension(name) { return String(name ?? "").toLowerCase().match(/\.[a-z0-9]+$/)?.[0] ?? ""; }
  function addFileAttachment(file, tabId = currentTab()?.id) {
    if (!tabId || !findTab(tabId) || pendingChatByTab.has(tabId)) return;
    const extension = fileExtension(file?.name);
    if (!FILE_EXTENSIONS.has(extension)) { showToast("That file type is not supported"); return; }
    if (file.size > 20 * 1024 * 1024) { showToast("Files must be 20 MiB or smaller"); return; }
    if (attachmentList(tabId).filter((item) => item.kind === "file").length >= MAX_FILES) { showToast(`Attach up to ${MAX_FILES} files per message`); return; }
    const item = { id: `attachment-${Date.now()}-${Math.random()}`, kind: "file", name: file.name, extension, file, previewUrl: "", path: "", status: "loading", promise: null, released: false };
    const list = attachmentList(tabId); list.push(item); attachmentsByTab.set(tabId, list);
    startUpload(item, tabId, async (body, headers) => await keyedFetch("/api/paste-file", { method: "POST", headers: { "Content-Type": "application/octet-stream", ...headers }, body }));
  }
  function transcriptImageUrl(path) { return `/api/paste-image?path=${encodeURIComponent(path)}`; }
  // The original name the server kept, or (an older message saved without names) a plain numbered one, never the stored file name.
  function sentName(message, key, index, fallback) {
    const names = Array.isArray(message?.[key]) ? message[key] : [];
    return typeof names[index] === "string" && names[index] ? names[index] : fallback;
  }
  function messageImages(message) {
    const images = Array.isArray(message.images) ? message.images : [];
    return images.map((path, index) => {
      const name = sentName(message, "imageNames", index, images.length > 1 ? `Image ${index + 1}` : "Image");
      return `<button type="button" class="file img" data-open-shot="${esc(path)}" title="${esc(name)}"><img class="thumb" src="${esc(transcriptImageUrl(path))}" alt=""><span class="fnm">${esc(name)}</span></button>`;
    }).join("");
  }
  function messageFiles(message) {
    const files = Array.isArray(message.files) ? message.files : [];
    return files.map((path, index) => {
      const ext = fileExtension(path), name = sentName(message, "fileNames", index, `File${files.length > 1 ? ` ${index + 1}` : ""}${ext}`);
      return `<span class="file file-chip" title="${esc(name)}"><span class="file-icon" aria-hidden="true">${esc(ext.slice(1) || "file")}</span><span class="fnm">${esc(name)}</span></span>`;
    }).join("");
  }
  // The screenshot viewer names a picture by the name it was sent with.
  function shotName(tab, path) {
    for (const message of transcript(tab)) {
      const index = Array.isArray(message.images) ? message.images.indexOf(path) : -1;
      if (index >= 0) return sentName(message, "imageNames", index, "Screenshot");
    }
    return String(path).split(/[\\/]/).at(-1) || "Screenshot";
  }
