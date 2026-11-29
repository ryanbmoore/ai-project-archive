(() => {
  if (document.getElementById("project-full-exporter-button")) return;

  const SITE = location.hostname.includes("chatgpt") ? "chatgpt" :
    location.hostname.includes("claude") ? "claude" : null;
  if (!SITE) return;

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const safe = value => String(value || "untitled")
    .replace(/[\\\\/:*?"<>|\n\r]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 90) || "untitled";
  const json = async (url, options = {}) => {
    const response = await fetch(url, { credentials: "include", ...options });
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    return response.json();
  };
  const textOf = value => typeof value === "string" ? value : "";
  const sha256 = async blob => {
    const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  };
  const auditMarkdown = (service, projectName, records, limitations = []) => {
    const lines = [
      "# Export audit", "",
      `- Provider: ${service}`,
      `- Project: ${projectName}`,
      `- Generated: ${new Date().toISOString()}`,
      `- Discovered file records: ${records.length}`,
      `- Downloaded and verified: ${records.filter(item => item.status === "downloaded and verified").length}`,
      `- Failed: ${records.filter(item => item.status === "failed").length}`,
      `- Skipped: ${records.filter(item => item.status === "skipped").length}`, "",
      "## File-by-file inventory", ""
    ];
    if (!records.length) lines.push("No individual file references were returned by the inspected endpoints.", "");
    for (const item of records) {
      lines.push(`### ${item.original_filename || item.filename || "Unnamed file"}`);
      lines.push(`- Provider: ${service}`);
      lines.push(`- Project: ${projectName}`);
      lines.push(`- Origin type: ${item.origin_type || "Origin unknown"}`);
      lines.push(`- Conversation: ${item.conversation_title || "Project-level"}`);
      lines.push(`- Direction: ${item.direction || "unknown"}`);
      if (item.representation) lines.push(`- Representation: ${item.representation}`);
      if (item.original_binary_retrieved === false) lines.push("- Original binary: Not retrieved; this is a text extraction.");
      lines.push(`- Status: ${item.status || "not inspected"}`);
      if (item.destination) lines.push(`- ZIP path: ${item.destination}`);
      if (item.bytes !== undefined) lines.push(`- Size: ${item.bytes} bytes`);
      if (item.sha256) lines.push(`- SHA-256: ${item.sha256}`);
      if (item.reason) lines.push(`- Reason: ${item.reason}`);
      if (item.origins?.length > 1) lines.push(`- Additional origins: ${item.origins.slice(1).join("; ")}`);
      lines.push("");
    }
    if (limitations.length) {
      lines.push("## Inspection limitations", "");
      for (const limitation of limitations) lines.push(`- ${limitation}`);
      lines.push("");
    }
    lines.push("A missing record means the service did not expose that item to this inspection; it does not prove the item does not exist.");
    lines.push("SHA-256 values are fingerprints of the retrieved bytes; they do not prove the provider exposed every asset or that an unavailable source copy matches.");
    return lines.join("\n");
  };
  const markdown = (title, messages) => {
    const body = messages.map((m, i) =>
      `## ${m.role === "user" ? "You" : m.role === "assistant" ? "AI" : m.role || "Message"} · ${i + 1}\n\n${m.text || "[Non-text content; see conversation.json]"}\n`
    ).join("\n");
    return `# ${title}\n\n${body}`;
  };

  function collectChatGPTAssets(raw) {
    const found = [];
    function walk(value, role, seen) {
      if (!value || typeof value !== "object" || seen.has(value)) return;
      seen.add(value);
      if (Array.isArray(value)) { value.forEach(item => walk(item, role, seen)); return; }
      const pointer = value.asset_pointer || value.assetPointer;
      const rawId = typeof pointer === "string" ? pointer.replace(/^sediment:\/\//, "") : "";
      // library_file_id identifies a My Files/library reference, not a conversation attachment.
      const id = rawId || value.file_id || value.file_uuid || value.fileId;
      const name = value.file_name || value.filename || value.name || (id ? `${id}.bin` : "");
      if (id && typeof id === "string" && /^(file[-_]|[a-f0-9]{24,})/i.test(id)) {
        const source = role === "user" ? "uploaded" : role === "assistant" ? "generated" : "unknown";
        found.push({ id, name: safe(name), source, reference_field: pointer ? "asset_pointer" : value.file_id ? "file_id" : value.file_uuid ? "file_uuid" : "file_reference" });
      }
      for (const [key, child] of Object.entries(value)) {
        if (key === "asset_pointer" && typeof child === "string") continue;
        walk(child, role, seen);
      }
    }
    const messages = Object.values(raw.mapping || {}).map(node => node?.message).filter(Boolean);
    if (messages.length) {
      for (const message of messages) walk(message, message.author?.role || "unknown", new WeakSet());
    } else {
      walk(raw, "unknown", new WeakSet());
    }
    return found;
  }

  function collectChatGPTLibraryReferences(raw) {
    const found = [];
    const messages = Object.values(raw.mapping || {}).map(node => node?.message).filter(Boolean);
    const values = value => Array.isArray(value) ? value : value && typeof value === "object" ? Object.values(value) : [];
    const add = (reference, referenceType, message) => {
      if (!reference || typeof reference !== "object" || typeof reference.library_file_id !== "string") return;
      found.push({
        id: reference.library_file_id,
        filename: reference.name || reference.title || reference.file_name || reference.filename || reference.matched_text || reference.library_file_id,
        reference_type: referenceType,
        source: reference.source || "unknown",
        library_artifact_type: reference.library_artifact_type || "unknown",
        message_role: message.author?.role || "unknown",
        message_id: message.id || "unknown",
        status: "reference only — not a conversation attachment"
      });
    };
    for (const message of messages) {
      const metadata = message.metadata || {};
      for (const block of values(metadata.writing_blocks)) add(block, "writing block", message);
      for (const reference of values(metadata.content_references)) add(reference, "content reference", message);
      for (const citation of values(metadata.citations)) add(citation.metadata?.extra, "citation metadata", message);
    }
    return found;
  }

  async function downloadChatGPTFile(fileId, conversationIds) {
    const candidates = [
      `/backend-api/files/download/${encodeURIComponent(fileId)}?inline=false`,
      ...conversationIds.map(id => `/backend-api/files/download/${encodeURIComponent(fileId)}?conversation_id=${encodeURIComponent(id)}&inline=false`)
    ];
    let lastError = "No download route succeeded";
    for (const url of candidates) {
      try {
        const response = await fetch(url, { credentials: "include" });
        if (!response.ok) { lastError = `HTTP ${response.status}`; continue; }
        const type = response.headers.get("content-type") || "";
        if (type.includes("application/json")) {
          const payload = await response.json();
          if (payload.download_url) {
            const fileResponse = await fetch(payload.download_url, { credentials: "include" });
            if (fileResponse.ok) return { blob: await fileResponse.blob(), name: payload.file_name || fileId };
            lastError = `Download URL returned HTTP ${fileResponse.status}`;
          } else lastError = "Download response contained no download_url";
        } else {
          return { blob: await response.blob(), name: response.headers.get("content-disposition")?.match(/filename="?([^";]+)"?/i)?.[1] || fileId };
        }
      } catch (error) { lastError = error.message || String(error); }
    }
    throw new Error(lastError);
  }

  async function exportChatGPT(setStatus) {
    const match = location.pathname.match(/\/g\/(g-p-[^/]+)/);
    if (!match) throw new Error("Open a ChatGPT Project page before exporting.");
    const projectId = match[1];
    const session = await json("/api/auth/session");
    if (!session.accessToken) throw new Error("Could not obtain the signed-in ChatGPT session.");
    const headers = { Authorization: "Bearer " + session.accessToken };
    const apiJson = (url) => json(url, { headers });

    setStatus("Reading Project details…");
    let projectMeta = null;
    let metadataError = null;
    try {
      let cursor = "";
      for (let page = 0; page < 30; page++) {
        const query = new URLSearchParams({ owned_only: "true", conversations_per_gizmo: "0" });
        if (cursor) query.set("cursor", cursor);
        const response = await apiJson(`/backend-api/gizmos/snorlax/sidebar?${query}`);
        const items = response.items || [];
        for (const item of items) {
          const outer = item.gizmo || item;
          const inner = outer.gizmo || outer;
          if (inner.id === projectId) { projectMeta = { ...inner, files: outer.files || inner.files || [] }; break; }
        }
        if (projectMeta || !response.cursor) break;
        cursor = response.cursor;
      }
    } catch (error) {
      metadataError = error.message || String(error);
      console.warn("[Project Full Exporter] Project metadata lookup failed", error);
    }

    setStatus("Listing Project conversations…");
    const conversations = [];
    let cursor = "0";
    for (let page = 0; page < 100; page++) {
      const response = await apiJson(`/backend-api/gizmos/${projectId}/conversations?cursor=${encodeURIComponent(cursor)}`);
      conversations.push(...(response.items || []));
      if (!response.cursor) break;
      cursor = response.cursor;
    }
    if (!conversations.length) throw new Error("No conversations were returned for this Project.");

    const projectName = projectMeta?.display?.name || projectMeta?.name || document.title.replace(/\s*[|–-]\s*ChatGPT.*$/i, "") || "ChatGPT Project";
    const root = safe(projectName);
    const files = [];
    const failures = [];
    const captured = [];
    const projectFileEntries = [];
    if (metadataError) failures.push({ area: "project metadata", item: projectId, reason: metadataError });
    else if (!projectMeta) failures.push({ area: "project metadata", item: projectId, reason: "Project metadata and project-level source file references were not returned by the sidebar endpoint." });
    const instructions = projectMeta?.instructions || projectMeta?.display?.description || "";
    files.push({ name: `${root}/project/project.json`, text: JSON.stringify({
      service: "ChatGPT", project_id: projectId, name: projectName,
      instructions, metadata: projectMeta || null,
      captured_at: new Date().toISOString()
    }, null, 2) });
    files.push({ name: `${root}/project/instructions.md`, text: `# Project instructions\n\n${instructions || "No project instructions were exposed by the Project metadata endpoint."}\n` });

    const conversationIds = conversations.map(item => item.id);
    const allAssets = [];
    const allLibraryReferences = [];
    for (const [index, item] of conversations.entries()) {
      setStatus(`Reading conversation ${index + 1}/${conversations.length}…`);
      try {
        const raw = await apiJson(`/backend-api/conversation/${item.id}`);
        const chain = [];
        for (let node = raw.current_node; node; node = raw.mapping?.[node]?.parent) {
          const record = raw.mapping?.[node];
          if (!record) break;
          chain.push(record);
        }
        const messages = chain.reverse().map(node => node.message).filter(Boolean).map(message => ({
          role: message.author?.role || "unknown",
          text: (message.content?.parts || []).map(part => typeof part === "string" ? part :
            part?.text || (part?.asset_pointer ? "[Attachment: " + part.asset_pointer + "]" : "")).filter(Boolean).join("\n")
        }));
        const title = item.title || raw.title || `Conversation ${index + 1}`;
        const folder = `${root}/conversations/${String(index + 1).padStart(3, "0")} - ${safe(title)}`;
        files.push({ name: `${folder}/conversation.md`, text: markdown(title, messages) });
        files.push({ name: `${folder}/conversation.json`, text: JSON.stringify(raw, null, 2) });
        const assets = collectChatGPTAssets(raw);
        for (const asset of assets) allAssets.push({ ...asset, folder, conversationId: item.id, conversationTitle: title, origin_type: asset.source === "uploaded" ? "conversation upload" : asset.source === "generated" ? "conversation-generated" : "Origin unknown", direction: asset.source || "unknown" });
        const libraryReferences = collectChatGPTLibraryReferences(raw);
        for (const reference of libraryReferences) allLibraryReferences.push({ ...reference, conversationId: item.id, conversationTitle: title });
        captured.push({ title, id: item.id, message_count: messages.length, assets_found: assets.length, library_references_found: libraryReferences.length });
      } catch (error) {
        failures.push({ area: "conversation", item: item.title || item.id, reason: error.message || String(error) });
      }
      await sleep(120);
    }

    const projectFiles = projectMeta?.files || [];
    for (const [index, entry] of projectFiles.entries()) {
      const fileId = entry.file_id || entry.id;
      const originalName = entry.name || entry.filename || `project-file-${index + 1}.bin`;
      const name = safe(originalName);
      if (!fileId) {
        projectFileEntries.push({ name, filename: name, original_filename: originalName, origin_type: "project-level", conversation_title: "Project-level", direction: "unknown", status: "skipped", reason: "No file ID in Project metadata." });
        failures.push({ area: "project knowledge", item: name, reason: "No file ID in Project metadata." });
        continue;
      }
      setStatus(`Downloading Project source ${index + 1}/${projectFiles.length}…`);
      let saved = false;
      try {
        const result = await downloadChatGPTFile(fileId, conversationIds);
        const blob = result.blob;
        files.push({ name: `${root}/project/knowledge/${name}`, data: blob });
        projectFileEntries.push({ id: fileId, name, filename: name, original_filename: entry.name || entry.filename || name, origin_type: "project-level", conversation_title: "Project-level", direction: "unknown", status: "downloaded and verified", saved_as: `project/knowledge/${name}`, destination: `${root}/project/knowledge/${name}`, bytes: blob.size, sha256: await sha256(blob) });
        saved = true;
      } catch (error) {
        projectFileEntries.push({ id: fileId, name, filename: name, original_filename: entry.name || entry.filename || name, origin_type: "project-level", conversation_title: "Project-level", direction: "unknown", status: "failed", reason: error.message || String(error) });
        failures.push({ area: "project knowledge", item: name, reason: error.message || String(error) });
      }
      if (!saved) await sleep(80);
    }

    const unique = new Map();
    for (const asset of allAssets) {
      if (!unique.has(asset.id)) {
        asset.origins = [asset.conversationTitle || "Origin unknown"];
        unique.set(asset.id, asset);
      } else {
        unique.get(asset.id).origins.push(asset.conversationTitle || "Origin unknown");
      }
    }
    let assetIndex = 0;
    for (const asset of unique.values()) {
      assetIndex++;
      setStatus(`Downloading conversation file ${assetIndex}/${unique.size}…`);
      try {
        const result = await downloadChatGPTFile(asset.id, [asset.conversationId, ...conversationIds]);
        const filename = safe(result.name || asset.name || asset.id);
        const category = asset.source === "generated" ? "generated" : asset.source === "uploaded" ? "uploads" : "unclassified";
        files.push({ name: `${asset.folder}/${category}/${filename}`, data: result.blob });
        asset.status = "downloaded and verified";
        asset.saved_as = `${category}/${filename}`;
        asset.destination = `${asset.folder}/${category}/${filename}`;
        asset.filename = filename;
        asset.original_filename = result.name || asset.name || asset.id;
        asset.bytes = result.blob.size;
        asset.sha256 = await sha256(result.blob);
      } catch (error) {
        asset.status = "failed";
        asset.filename = asset.name || asset.id;
        asset.reason = error.message || String(error);
        failures.push({ area: "conversation file", item: asset.name || asset.id, conversation_title: asset.conversationTitle || "Origin unknown", origin_type: asset.origin_type || "Origin unknown", reason: asset.reason });
      }
    }

    for (const occurrence of allAssets) {
      const retrieved = unique.get(occurrence.id);
      if (retrieved && retrieved !== occurrence) {
        for (const key of ["status", "filename", "original_filename", "destination", "bytes", "sha256", "reason"]) {
          if (retrieved[key] !== undefined) occurrence[key] = retrieved[key];
        }
      }
    }

    files.push({ name: `${root}/export-manifest.json`, text: JSON.stringify({
      service: "ChatGPT", project_id: projectId, project_name: projectName,
      exported_at: new Date().toISOString(), conversation_count: captured.length,
      project_files: projectFileEntries, conversations: captured,
      conversation_assets: [...unique.values()],
      conversation_file_occurrences: allAssets,
      library_reference_occurrences: allLibraryReferences,
      library_reference_id_count: new Set(allLibraryReferences.map(reference => reference.id)).size,
      failure_count: failures.length
    }, null, 2) });
    const chatAudit = [
      ...projectFileEntries,
      ...allAssets.map(asset => ({
        ...asset,
        filename: asset.filename || asset.name || asset.id,
        origin_type: asset.origin_type || "Origin unknown",
        conversation_title: asset.conversationTitle || "Origin unknown",
        direction: asset.direction || "unknown"
      }))
    ];
    const libraryReferenceGroups = new Map();
    for (const reference of allLibraryReferences) {
      let group = libraryReferenceGroups.get(reference.id);
      if (!group) {
        group = { id: reference.id, filenames: new Set(), referenceTypes: new Set(), artifactTypes: new Set(), sources: new Set(), conversations: new Map(), occurrences: 0 };
        libraryReferenceGroups.set(reference.id, group);
      }
      group.occurrences++;
      if (reference.filename && reference.filename !== reference.id) group.filenames.add(reference.filename);
      group.referenceTypes.add(reference.reference_type);
      group.artifactTypes.add(reference.library_artifact_type);
      group.sources.add(reference.source);
      group.conversations.set(reference.conversationTitle, (group.conversations.get(reference.conversationTitle) || 0) + 1);
    }
    const libraryLines = [
      "## ChatGPT library references — separate from conversation attachments",
      "",
      `- Reference occurrences: ${allLibraryReferences.length}`,
      `- Distinct library file IDs: ${libraryReferenceGroups.size}`,
      "- These are metadata pointers to My Files/library material or writing blocks. They are not classified as conversation uploads or generated attachments, and no binary download was attempted.",
      ""
    ];
    if (!libraryReferenceGroups.size) libraryLines.push("No library references were exposed in the inspected conversation metadata.", "");
    for (const group of libraryReferenceGroups.values()) {
      libraryLines.push(`### ${[...group.filenames].join("; ") || group.id}`);
      libraryLines.push(`- Library file ID: ${group.id}`);
      libraryLines.push(`- Reference types: ${[...group.referenceTypes].join("; ")}`);
      libraryLines.push(`- Library artifact types: ${[...group.artifactTypes].join("; ")}`);
      libraryLines.push(`- Sources: ${[...group.sources].join("; ")}`);
      libraryLines.push(`- Occurrences: ${group.occurrences}`);
      libraryLines.push(`- Conversations: ${[...group.conversations].map(([title, count]) => count > 1 ? `${title} (${count} references)` : title).join("; ")}`);
      libraryLines.push("- Status: Reference only — not a conversation attachment; binary not attempted.", "");
    }
    const auditText = auditMarkdown("ChatGPT", projectName, chatAudit, [
      "Project-level file discovery is limited to references exposed by the sidebar metadata response.",
      "Conversation attachment discovery is limited to file IDs and asset pointers exposed by the conversation payloads.",
      "My Files/library references and writing blocks are inventoried separately below and are not treated as conversation attachments.",
      "Links, embedded images, and other non-file artifacts are not exhaustively inventoried by this build."
    ]);
    files.push({ name: `${root}/EXPORT AUDIT.md`, text: auditText + "\n\n" + libraryLines.join("\n") });
    files.push({ name: `${root}/recovery-report.md`, text: makeReport(failures, projectFileEntries, [...unique.values()]) });
    return { root, files, conversations: captured.length, failures: failures.length };
  }

  async function resolveClaudeOrg() {
    const orgs = await json("/api/organizations");
    for (const org of orgs) {
      try {
        await json(`/api/organizations/${org.uuid}/chat_conversations_v2?limit=1&starred=false&consistency=eventual`);
        return org.uuid;
      } catch { /* API/Console orgs can reject chat routes; test the next org. */ }
    }
    if (orgs[0]?.uuid) return orgs[0].uuid;
    throw new Error("Could not identify the Claude chat organization.");
  }

  async function downloadClaudePath(orgId, conversationId, path) {
    const url = `/api/organizations/${orgId}/conversations/${conversationId}/wiggle/download-file?${new URLSearchParams({ path })}`;
    const response = await fetch(url, { credentials: "include" });
    if (!response.ok) throw new Error(`HTTP ${response.status} for file path ${path}`);
    return response.blob();
  }

  function collectClaudeFiles(raw) {
    const uploads = new Map();
    const generated = new Map();
    const unknown = new Map();
    const seen = new WeakSet();
    function walk(value, context = "unknown") {
      if (!value || typeof value !== "object" || seen.has(value)) return;
      seen.add(value);
      if (Array.isArray(value)) { value.forEach(item => walk(item, context)); return; }
      const role = value.sender || value.role || context;
      if (Array.isArray(value.files)) {
        for (const f of value.files) {
          const name = f.file_name || f.filename || f.name;
          const isGenerated = role === "assistant" || context === "generated";
          const isUploaded = role === "human" || role === "user";
          const target = isGenerated ? generated : isUploaded ? uploads : unknown;
          const folder = isGenerated ? "outputs" : isUploaded ? "uploads" : null;
          if (name) target.set(name, { name, ...(folder ? { path: `/mnt/user-data/${folder}/${name}` } : {}) });
          else if (f.file_uuid) target.set(f.file_uuid, { name: f.file_uuid, id: f.file_uuid });
        }
      }
      const filepaths = value.filepaths || value.present_files?.filepaths;
      if (Array.isArray(filepaths)) {
        for (const path of filepaths) if (typeof path === "string" && path.startsWith("/mnt/user-data/")) {
          generated.set(path, { name: path.split("/").pop(), path });
        }
      }
      if (Array.isArray(value.generated_files)) {
        for (const f of value.generated_files) {
          const id = f.id || f.file_id;
          if (id) generated.set(id, { id, name: f.filename || f.file_name || id });
        }
      }
      for (const [key, child] of Object.entries(value)) {
        if (key === "files" || key === "generated_files" || key === "filepaths") continue;
        walk(child, key === "present_files" ? "generated" : role);
      }
    }
    walk(raw);
    return { uploads: [...uploads.values()], generated: [...generated.values()], unknown: [...unknown.values()] };
  }

  async function downloadClaudeId(orgId, id) {
    const urls = [
      `/api/organizations/${orgId}/files/${encodeURIComponent(id)}/contents`,
      `/api/organizations/${orgId}/generated_files/${encodeURIComponent(id)}/contents`
    ];
    let last = "No file route succeeded";
    for (const url of urls) {
      try {
        const response = await fetch(url, { credentials: "include" });
        if (response.ok) return response.blob();
        last = `HTTP ${response.status}`;
      } catch (error) { last = error.message || String(error); }
    }
    throw new Error(last);
  }

  async function exportClaude(setStatus) {
    const match = location.pathname.match(/\/project\/([0-9a-f-]+)/i);
    if (!match) throw new Error("Open a Claude Project page before exporting.");
    const projectId = match[1];
    setStatus("Connecting to Claude Project…");
    const orgId = await resolveClaudeOrg();
    let projectMeta = {};
    try { projectMeta = await json(`/api/organizations/${orgId}/projects/${projectId}`); } catch (error) {
      console.warn("[Project Full Exporter] Project metadata lookup failed", error);
    }
    const projectName = projectMeta.name || projectMeta.project?.name ||
      document.title.replace(/\s*[|–-]\s*Claude.*$/i, "") || "Claude Project";
    const root = safe(projectName);
    const files = [];
    const failures = [];
    const captured = [];
    files.push({ name: `${root}/project/project.json`, text: JSON.stringify({
      service: "Claude", project_id: projectId, organization_id: orgId,
      name: projectName, metadata: projectMeta, captured_at: new Date().toISOString()
    }, null, 2) });
    const instructions = projectMeta.prompt_template || projectMeta.instructions || projectMeta.description || "";
    files.push({ name: `${root}/project/instructions.md`, text: `# Project instructions\n\n${instructions || "No instructions were exposed by the Project details endpoint."}\n` });

    setStatus("Reading Project knowledge…");
    let docs = [];
    try {
      const result = await json(`/api/organizations/${orgId}/projects/${projectId}/docs`);
      docs = Array.isArray(result) ? result : result.docs || result.items || result.data || [];
    } catch (error) {
      failures.push({ area: "project knowledge listing", item: projectName, reason: error.message || String(error) });
    }
    const knowledgeIndex = docs.map((doc, index) => {
      const originalName = doc.file_name || doc.filename || doc.name || `project-document-${index + 1}.txt`;
      const name = safe(originalName);
      return { id: doc.uuid || doc.id || null, name, filename: name, original_filename: originalName, origin_type: "project-level", conversation_title: "Project-level", direction: "unknown", status: "discovered" };
    });

    setStatus("Listing Project conversations…");
    let list = [];
    try {
      list = await json(`/api/organizations/${orgId}/projects/${projectId}/conversations`);
      if (!Array.isArray(list)) throw new Error("Unexpected response shape");
    } catch {
      const all = await json(`/api/organizations/${orgId}/chat_conversations`);
      list = all.filter(item => item.project_uuid === projectId);
    }
    if (!list.length) throw new Error("No conversations were returned for this Claude Project.");

    const allAssets = [];
    for (const [index, item] of list.entries()) {
      const id = item.uuid || item.id;
      setStatus(`Reading Claude conversation ${index + 1}/${list.length}…`);
      try {
        const raw = await json(`/api/organizations/${orgId}/chat_conversations/${id}?tree=True&rendering_mode=messages&render_all_tools=true`);
        const messages = (raw.chat_messages || []).map(message => ({
          role: message.sender === "human" ? "user" : message.sender === "assistant" ? "assistant" : message.sender || "unknown",
          text: Array.isArray(message.content) ? message.content.map(block =>
            block.type === "text" ? block.text :
            block.type === "tool_use" ? `[Tool use: ${block.name || "tool"}]` :
            block.type === "tool_result" ? "[Tool result; see conversation.json]" :
            block.type === "image" ? "[Image attachment]" : "").filter(Boolean).join("\n") : message.text || ""
        }));
        const title = raw.name || item.name || `Conversation ${index + 1}`;
        const folder = `${root}/conversations/${String(index + 1).padStart(3, "0")} - ${safe(title)}`;
        files.push({ name: `${folder}/conversation.md`, text: markdown(title, messages) });
        files.push({ name: `${folder}/conversation.json`, text: JSON.stringify(raw, null, 2) });
        const refs = collectClaudeFiles(raw);
        for (const ref of refs.uploads) allAssets.push({ ...ref, kind: "uploads", folder, conversationId: id, conversationTitle: title, origin_type: "conversation upload", direction: "uploaded" });
        for (const ref of refs.generated) allAssets.push({ ...ref, kind: "generated", folder, conversationId: id, conversationTitle: title, origin_type: "conversation-generated", direction: "generated" });
        for (const ref of refs.unknown) allAssets.push({ ...ref, kind: "unknown", folder, conversationId: id, conversationTitle: title, origin_type: "Origin unknown", direction: "unknown" });
        captured.push({ title, id, message_count: messages.length, upload_refs: refs.uploads.length, generated_refs: refs.generated.length });
      } catch (error) {
        failures.push({ area: "conversation", item: item.name || id, reason: error.message || String(error) });
      }
      await sleep(120);
    }

    setStatus("Retrieving discovered Project knowledge…");
    for (const [index, doc] of docs.entries()) {
      const record = knowledgeIndex[index];
      let body = doc.content || doc.text || doc.document?.content || "";
      let detailError = "";
      if (!body && (doc.uuid || doc.id)) {
        try {
          const detail = await json(`/api/organizations/${orgId}/projects/${projectId}/docs/${doc.uuid || doc.id}`);
          body = detail.content || detail.text || "";
        } catch (error) {
          detailError = error.message || String(error);
        }
      }
      if (body) {
        const knowledgeText = String(body);
        const knowledgePath = `${root}/project/knowledge/${record.name}.txt`;
        files.push({ name: knowledgePath, text: knowledgeText });
        const knowledgeBlob = new Blob([knowledgeText], { type: "text/plain;charset=utf-8" });
        Object.assign(record, { filename: `${record.name}.txt`, status: "text representation exported", representation: "text-extracted", original_binary_retrieved: false, retrieval_method: "Claude Project document content/text field", destination: knowledgePath, bytes: knowledgeBlob.size, sha256: await sha256(knowledgeBlob) });
      } else {
        record.status = "failed";
        record.reason = detailError || "Document content was not returned by the web app endpoint.";
        failures.push({ area: "project knowledge document", item: record.name, reason: record.reason });
      }
    }
    files.push({ name: `${root}/project/knowledge-index.json`, text: JSON.stringify(knowledgeIndex, null, 2) });

    const groupedAssets = new Map();
    for (const asset of allAssets) {
      const key = asset.path || asset.id;
      if (!key) {
        asset.status = "skipped";
        asset.reason = "No stable file path or ID was exposed.";
        failures.push({ area: "conversation file", item: asset.name || "Unnamed file reference", conversation_title: asset.conversationTitle || "Origin unknown", origin_type: asset.origin_type || "Origin unknown", reason: asset.reason });
        continue;
      }
      if (!groupedAssets.has(key)) {
        asset.origins = [asset.conversationTitle || "Origin unknown"];
        groupedAssets.set(key, asset);
      } else {
        groupedAssets.get(key).origins.push(asset.conversationTitle || "Origin unknown");
      }
    }
    const uniqueClaudeAssets = [...groupedAssets.values()];
    for (const [index, asset] of uniqueClaudeAssets.entries()) {
      setStatus(`Downloading Claude file ${index + 1}/${uniqueClaudeAssets.length}…`);
      try {
        let blob;
        if (asset.path) blob = await downloadClaudePath(orgId, asset.conversationId, asset.path);
        else if (asset.id) blob = await downloadClaudeId(orgId, asset.id);
        else throw new Error("No downloadable path or file ID.");
        const category = asset.kind === "generated" ? "generated" : asset.kind === "uploads" ? "uploads" : "unclassified";
        const name = safe(asset.name || asset.id || "attachment.bin");
        const destination = `${asset.folder}/${category}/${name}`;
        files.push({ name: destination, data: blob });
        asset.status = "downloaded and verified";
        asset.filename = name;
        asset.original_filename = asset.name || asset.id || asset.path;
        asset.destination = destination;
        asset.bytes = blob.size;
        asset.sha256 = await sha256(blob);
      } catch (error) {
        asset.status = "failed";
        asset.reason = error.message || String(error);
        asset.filename = asset.name || asset.id || asset.path;
        failures.push({ area: "conversation file", item: asset.filename, conversation_title: asset.conversationTitle || "Origin unknown", origin_type: asset.origin_type || "Origin unknown", reason: asset.reason });
      }
    }

    files.push({ name: `${root}/export-manifest.json`, text: JSON.stringify({
      service: "Claude", project_id: projectId, project_name: projectName,
      organization_id: orgId, exported_at: new Date().toISOString(),
      conversation_count: captured.length, knowledge_documents: knowledgeIndex,
      conversations: captured, conversation_files: uniqueClaudeAssets,
      conversation_file_occurrences: allAssets, failure_count: failures.length
    }, null, 2) });
    const claudeAudit = [
      ...knowledgeIndex,
      ...uniqueClaudeAssets.map(asset => ({
        ...asset,
        filename: asset.filename || asset.name || asset.id || asset.path,
        origin_type: asset.origin_type || "Origin unknown",
        conversation_title: asset.conversationTitle || "Origin unknown",
        direction: asset.direction || "unknown"
      })),
      ...allAssets.filter(asset => !asset.path && !asset.id).map(asset => ({
        ...asset,
        filename: asset.name || "Unnamed file reference",
        origin_type: asset.origin_type || "Origin unknown",
        conversation_title: asset.conversationTitle || "Origin unknown",
        direction: asset.direction || "unknown"
      }))
    ];
    files.push({ name: `${root}/EXPORT AUDIT.md`, text: auditMarkdown("Claude", projectName, claudeAudit, [
      "Project document and conversation references are inventoried before project knowledge content and conversation attachments are retrieved.",
      "Conversation file references are limited to paths and IDs present in conversation payloads returned by Claude.",
      "Links, embedded images, and other non-file artifacts are not exhaustively inventoried by this build."
    ]) });
    files.push({ name: `${root}/recovery-report.md`, text: makeReport(failures, knowledgeIndex, allAssets) });
    return { root, files, conversations: captured.length, failures: failures.length };
  }

  function makeReport(failures, projectFiles, conversationFiles) {
    const lines = ["# Export recovery report", "", `Generated: ${new Date().toISOString()}`, "",
      `Project-level file records: ${projectFiles.length}`,
      `Conversation file references: ${conversationFiles.length}`,
      `Skipped records: ${[...projectFiles, ...conversationFiles].filter(item => item.status === "skipped").length}`,
      `Unresolved items: ${failures.length}`, ""];
    if (!failures.length) lines.push("No retrieval failures were reported by the adapter.");
    else {
      lines.push("## Items requiring attention", "");
      for (const item of failures) lines.push(`- **${item.area} — ${item.item}** [${item.conversation_title || "Project-level / unknown"}; ${item.origin_type || "origin not classified"}]: ${item.reason}`);
    }
    lines.push("", "This report only describes references the service exposed to the extension. It cannot prove that the service exposed every internal asset or historical version.");
    return lines.join("\n");
  }

  const button = document.createElement("button");
  button.id = "project-full-exporter-button";
  button.textContent = "⬇ Full Project Export";
  Object.assign(button.style, {
    position: "fixed", right: "18px", bottom: "18px", zIndex: 2147483647,
    padding: "12px 16px", borderRadius: "10px", border: "0", cursor: "pointer",
    background: "#174ea6", color: "#fff", font: "600 13px system-ui",
    boxShadow: "0 2px 10px #0005"
  });
  button.addEventListener("click", async () => {
    button.disabled = true;
    const original = "⬇ Full Project Export";
    const setStatus = value => { button.textContent = value; };
    try {
      setStatus("Starting…");
      const result = SITE === "chatgpt" ? await exportChatGPT(setStatus) : await exportClaude(setStatus);
      setStatus("Building ZIP…");
      const zip = await ProjectExporterZip.makeZip(result.files);
      const url = URL.createObjectURL(zip);
      const anchor = document.createElement("a");
      anchor.href = url;
      const providerName = SITE === "chatgpt" ? "GPT" : "Claude";
      const now = new Date();
      const pad = value => String(value).padStart(2, "0");
      const timestamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
      anchor.download = `${providerName} - ${result.root} - ${timestamp}.zip`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      setStatus(`Done · ${result.conversations} chats · ${result.failures} issues`);
    } catch (error) {
      console.error("[Project Full Exporter]", error);
      setStatus("Export error: " + (error?.message || String(error)).slice(0, 90));
    }
    button.disabled = false;
    setTimeout(() => { button.textContent = original; }, 12000);
  });
  document.documentElement.appendChild(button);
})();
