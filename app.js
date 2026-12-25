(function () {
  "use strict";

  let CONFIG = {
    productName: "VibeExit Pro",
    priceUsd: 19,
    checkoutUrl: "https://soldevtools.sell.app"
  };
  let isPro = localStorage.getItem("vibeexit_pro_unlocked") === "1";
  let lastAudit = null;

  // Load runtime config & hosting targets
  fetch("./config.json").then(r => (r.ok ? r.json() : null)).then(d => {
    if (d) CONFIG = Object.assign(CONFIG, d);
    applyConfig();
  }).catch(() => applyConfig());

  fetch("./affiliates.json").then(r => (r.ok ? r.json() : null)).then(list => {
    if (!Array.isArray(list)) return;
    const grid = document.getElementById("hostLinksGrid");
    if (!grid) return;
    grid.innerHTML = list.map(h => `
      <a class="host-card" href="${escapeHtml(h.url)}" target="_blank" rel="noopener">
        <strong>${escapeHtml(h.name)} →</strong>
        <span>${escapeHtml(h.bestFor)}</span>
      </a>
    `).join("");
  }).catch(() => {});

  function applyConfig() {
    document.querySelectorAll("[data-pro-link]").forEach(el => { el.href = CONFIG.checkoutUrl; });
    document.querySelectorAll("[data-pro-price]").forEach(el => { el.textContent = "$" + CONFIG.priceUsd; });
    const badge = document.getElementById("proStatusBadge");
    if (badge) {
      badge.textContent = isPro ? "PRO UNLOCKED" : "FREE HEALTH REPORT";
      badge.className = isPro ? "badge badge-pro" : "badge badge-free";
    }
  }

  // Live Countdowns: Rocket.new (2026-12-31 23:59:59 UTC) & Anything/Create.xyz (2027-01-04 23:59:59 UTC)
  const ROCKET_END = Date.UTC(2026, 11, 31, 23, 59, 59);
  const ANYTHING_END = Date.UTC(2027, 0, 4, 23, 59, 59);
  function fmtCountdown(target) {
    const diff = Math.max(0, target - Date.now());
    if (diff === 0) return "SHUTDOWN REACHED";
    const d = Math.floor(diff / 86400000);
    const h = Math.floor((diff % 86400000) / 3600000);
    const m = Math.floor((diff % 3600000) / 60000);
    return `${d}d ${String(h).padStart(2, "0")}h ${String(m).padStart(2, "0")}m`;
  }
  function tick() {
    const rEl = document.getElementById("cdRocket");
    const aEl = document.getElementById("cdAnything");
    if (rEl) rEl.textContent = fmtCountdown(ROCKET_END);
    if (aEl) aEl.textContent = fmtCountdown(ANYTHING_END);
  }
  setInterval(tick, 15000);
  tick();

  // Pure JS ZIP Reader (Stored + Deflate-raw via Web DecompressionStream)
  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("Your browser lacks DecompressionStream for deflated ZIP entries.");
    }
    const ds = new DecompressionStream("deflate-raw");
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }

  async function readZipFile(arrayBuffer) {
    const dv = new DataView(arrayBuffer);
    const u8 = new Uint8Array(arrayBuffer);
    // Find End of Central Directory (0x06054b50)
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("Not a valid ZIP archive.");
    const cdSize = dv.getUint32(eocd + 12, true);
    const cdOffset = dv.getUint32(eocd + 16, true);
    const decoder = new TextDecoder("utf-8", { fatal: false });
    const files = [];
    let pos = cdOffset;
    const end = cdOffset + cdSize;

    while (pos < end) {
      if (dv.getUint32(pos, true) !== 0x02014b50) break;
      const method = dv.getUint16(pos + 10, true);
      const compSize = dv.getUint32(pos + 20, true);
      const nameLen = dv.getUint16(pos + 28, true);
      const extraLen = dv.getUint16(pos + 30, true);
      const commentLen = dv.getUint16(pos + 32, true);
      const localHeaderOffset = dv.getUint32(pos + 42, true);
      const name = decoder.decode(u8.subarray(pos + 46, pos + 46 + nameLen));
      pos += 46 + nameLen + extraLen + commentLen;

      if (name.endsWith("/") || !isTextCandidate(name)) continue;
      const lhNameLen = dv.getUint16(localHeaderOffset + 26, true);
      const lhExtraLen = dv.getUint16(localHeaderOffset + 28, true);
      const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
      const rawSlice = u8.subarray(dataStart, dataStart + compSize);
      if (compSize > 2 * 1024 * 1024) continue; // skip >2MB single blobs

      try {
        let contentBytes;
        if (method === 0) contentBytes = rawSlice;
        else if (method === 8) contentBytes = await inflateRaw(rawSlice);
        else continue;
        files.push({ path: name, content: decoder.decode(contentBytes) });
      } catch (e) {}
    }
    return files;
  }

  function isTextCandidate(path) {
    const p = path.toLowerCase();
    if (p.includes("node_modules/") || p.includes(".git/") || p.includes("dist/") || p.includes(".next/")) return false;
    const ext = p.split(".").pop();
    const base = p.split("/").pop();
    if (base.startsWith(".env") || base === "dockerfile" || base === "procfile") return true;
    return ["js", "jsx", "ts", "tsx", "mjs", "cjs", "json", "html", "css", "md", "yaml", "yml", "toml", "sql", "prisma", "txt", "sh", "xml", "config"].includes(ext);
  }

  // Pure JS Stored ZIP Writer (zero dependencies)
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c ^= bytes[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function buildStoredZip(entries) {
    const enc = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const entry of entries) {
      const nameBytes = enc.encode(entry.name);
      const dataBytes = enc.encode(entry.content);
      const crc = crc32(dataBytes);

      const lh = new Uint8Array(30 + nameBytes.length);
      const ldv = new DataView(lh.buffer);
      ldv.setUint32(0, 0x04034b50, true);
      ldv.setUint16(4, 20, true);
      ldv.setUint16(8, 0, true); // stored
      ldv.setUint32(14, crc, true);
      ldv.setUint32(18, dataBytes.length, true);
      ldv.setUint32(22, dataBytes.length, true);
      ldv.setUint16(26, nameBytes.length, true);
      lh.set(nameBytes, 30);
      localParts.push(lh, dataBytes);

      const cd = new Uint8Array(46 + nameBytes.length);
      const cdv = new DataView(cd.buffer);
      cdv.setUint32(0, 0x02014b50, true);
      cdv.setUint16(4, 20, true);
      cdv.setUint16(6, 20, true);
      cdv.setUint16(10, 0, true);
      cdv.setUint32(16, crc, true);
      cdv.setUint32(20, dataBytes.length, true);
      cdv.setUint32(24, dataBytes.length, true);
      cdv.setUint16(28, nameBytes.length, true);
      cdv.setUint32(42, offset, true);
      cd.set(nameBytes, 46);
      centralParts.push(cd);

      offset += lh.length + dataBytes.length;
    }

    const cdSize = centralParts.reduce((s, p) => s + p.length, 0);
    const eocd = new Uint8Array(22);
    const edv = new DataView(eocd.buffer);
    edv.setUint32(0, 0x06054b50, true);
    edv.setUint16(8, entries.length, true);
    edv.setUint16(10, entries.length, true);
    edv.setUint32(12, cdSize, true);
    edv.setUint32(16, offset, true);

    return new Blob([...localParts, ...centralParts, eocd], { type: "application/zip" });
  }

  // Scanner engine
  const RULES = [
    { cat: "Dying Domain", severity: "HIGH", re: /https?:\/\/[a-zA-Z0-9._-]*(created\.app|rocket\.new|create\.xyz|dhiwise\.com|anything\.com)[^\s"'`)]*/gi, fix: "Replace with your new custom domain or relative URL" },
    { cat: "Stripe Webhook", severity: "HIGH", re: /(whsec_[A-Za-z0-9_]+|stripe\.webhooks\.constructEvent|\/api\/[^\s"'`]*stripe[^\s"'`]*webhook[^\s"'`]*)/gi, fix: "Re-create webhook endpoint in Stripe Dashboard & update STRIPE_WEBHOOK_SECRET" },
    { cat: "OAuth Redirect", severity: "HIGH", re: /(redirect_uri|callbackUrl|NEXTAUTH_URL|AUTH_URL|\/api\/auth\/callback\/[a-z0-9_-]+)/gi, fix: "Add your new domain callback URL in Google/GitHub/Supabase OAuth console" },
    { cat: "Database URL", severity: "MED", re: /(postgres(?:ql)?:\/\/[^\s"'`]+|mongodb\+srv:\/\/[^\s"'`]+|rediss?:\/\/[^\s"'`]+|DATABASE_URL|SUPABASE_URL)/gi, fix: "Verify DB firewall/SSL allowlist from new host & set real secret in host env" }
  ];

  const PLACEHOLDER_RE = /^(|your[_-].*|placeholder.*|changeme.*|replace[_-].*|xxx+|todo.*|<.*>|\$\{.*\}|sk_test_placeholder.*)$/i;

  function auditFiles(files, sourceName) {
    const findings = [];
    const envVars = {}; // name -> { value, isPlaceholder, files: Set }
    let framework = "Node / Static Web App";
    let pkgJson = null;

    files.forEach(file => {
      const base = file.path.split("/").pop();
      if (base === "package.json") {
        try {
          pkgJson = JSON.parse(file.content);
          const deps = Object.assign({}, pkgJson.dependencies || {}, pkgJson.devDependencies || {});
          if (deps.next) framework = "Next.js";
          else if (deps.vite) framework = "Vite (React/SPA)";
          else if (deps.express || deps.fastify || deps.hono) framework = "Node.js API Server";
        } catch (e) {}
      }

      const lines = file.content.split(/\r?\n/);

      // Parse .env* files
      if (base.startsWith(".env")) {
        lines.forEach(line => {
          const m = line.match(/^\s*([A-Z][A-Z0-9_]{1,64})\s*=\s*(.*)$/);
          if (!m) return;
          const key = m[1];
          const val = m[2].trim().replace(/^["']|["']$/g, "");
          if (!envVars[key]) envVars[key] = { value: val, isPlaceholder: false, files: new Set() };
          envVars[key].files.add(file.path);
          if (PLACEHOLDER_RE.test(val) || val.toLowerCase().includes("your_") || val.toLowerCase().includes("example")) {
            envVars[key].isPlaceholder = true;
          }
        });
      }

      // Scan env references in code
      const envRefRe = /(?:process\.env\.|import\.meta\.env\.|Deno\.env\.get\(["'])([A-Z][A-Z0-9_]{2,64})/g;
      let em;
      while ((em = envRefRe.exec(file.content)) !== null) {
        const key = em[1];
        if (key === "NODE_ENV" || key === "MODE" || key === "DEV" || key === "PROD") continue;
        if (!envVars[key]) envVars[key] = { value: "", isPlaceholder: true, files: new Set() };
        envVars[key].files.add(file.path);
      }

      // Line-by-line pattern scan
      lines.forEach((line, idx) => {
        for (const rule of RULES) {
          rule.re.lastIndex = 0;
          const match = rule.re.exec(line);
          if (match) {
            findings.push({
              cat: rule.cat,
              severity: rule.severity,
              file: file.path,
              line: idx + 1,
              snippet: match[0].slice(0, 90),
              fix: rule.fix
            });
          }
        }
      });
    });

    const envList = Object.keys(envVars).sort().map(k => ({
      key: k,
      isPlaceholder: envVars[k].isPlaceholder,
      files: Array.from(envVars[k].files).slice(0, 3)
    }));

    const envTemplate = buildEnvTemplate(envList);
    const audit = { sourceName, fileCount: files.length, framework, pkgJson, findings, envList, envTemplate };
    lastAudit = audit;
    renderAudit(audit);
  }

  function buildEnvTemplate(envList) {
    if (envList.length === 0) return "# No environment variables detected in this export.\n";
    const lines = [
      "# Generated offline by VibeExit — replace placeholders with real production values",
      "# Rocket.new exports ship template-only env files; fill every key before cutover.",
      ""
    ];
    envList.forEach(e => {
      lines.push(`# Used in: ${e.files.join(", ")}${e.isPlaceholder ? "  [NEEDS REAL VALUE]" : ""}`);
      lines.push(`${e.key}=`);
    });
    return lines.join("\n") + "\n";
  }

  function buildMigrationFiles(a) {
    const isNext = a.framework === "Next.js";
    const isVite = a.framework.startsWith("Vite");

    const vercelJson = JSON.stringify(
      isNext
        ? { framework: "nextjs", cleanUrls: true }
        : isVite
        ? { framework: "vite", rewrites: [{ source: "/(.*)", destination: "/index.html" }] }
        : { cleanUrls: true, rewrites: [{ source: "/(.*)", destination: "/index.html" }] },
      null, 2
    );

    const dockerfile = isNext
      ? `FROM node:22-alpine AS builder\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci\nCOPY . .\nRUN npm run build\n\nFROM node:22-alpine\nWORKDIR /app\nENV NODE_ENV=production\nCOPY --from=builder /app ./\nEXPOSE 3000\nCMD ["npm", "start"]\n`
      : `FROM node:22-alpine AS builder\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci\nCOPY . .\nRUN npm run build\n\nFROM nginx:alpine\nCOPY --from=builder /app/dist /usr/share/nginx/html\nEXPOSE 80\nCMD ["nginx", "-g", "daemon off;"]\n`;

    const replitToml = `run = "${isNext ? "npm run build && npm start" : "npm run dev"}"\nentrypoint = "package.json"\n\n[nix]\nchannel = "stable-24_05"\n\n[deployment]\nrun = ["sh", "-c", "${isNext ? "npm start" : "npm run preview"}"]\n`;

    const domainCount = a.findings.filter(f => f.cat === "Dying Domain").length;
    const stripeCount = a.findings.filter(f => f.cat === "Stripe Webhook").length;
    const oauthCount = a.findings.filter(f => f.cat === "OAuth Redirect").length;
    const missingEnvCount = a.envList.filter(e => e.isPlaceholder).length;

    const checklistMd = `# VibeExit Cutover Checklist (${a.sourceName})
Detected stack: **${a.framework}** | Files scanned: **${a.fileCount}**

## 1. Environment Variables (${missingEnvCount} placeholder/missing detected)
- [ ] Copy \`.env.template\` values into your new host (Vercel / Railway / Replit / Docker).
- [ ] Never commit real secrets to Git.

## 2. Hardcoded Dying URLs (${domainCount} found)
${a.findings.filter(f => f.cat === "Dying Domain").map(f => `- [ ] \`${f.file}:${f.line}\` — replace \`${f.snippet}\``).join("\n") || "- [x] No hardcoded Rocket.new / created.app URLs detected."}

## 3. Stripe Webhooks (${stripeCount} references)
- [ ] Create new webhook endpoint pointing to \`https://YOUR-NEW-DOMAIN/api/webhooks/stripe\`.
- [ ] Copy the new \`whsec_...\` signing secret into \`STRIPE_WEBHOOK_SECRET\`.
- [ ] Send a test \`checkout.session.completed\` event from Stripe Dashboard.

## 4. OAuth Redirects (${oauthCount} references)
- [ ] Update Authorized Redirect URIs in Google / GitHub / Supabase Auth to \`https://YOUR-NEW-DOMAIN/...\`.
- [ ] Update \`NEXTAUTH_URL\` / \`AUTH_URL\` if present.

## 5. DNS Cutover (Before Rocket Dec 31 / Anything Jan 4)
- [ ] Lower DNS TTL to 300s 24h before switching.
- [ ] Point A / CNAME records to Vercel / Railway / self-hosted Nginx.
- [ ] Verify HTTPS cert issuance & run a live checkout + login smoke test.
`;

    return [
      { name: "vibeexit-migration/.env.template", content: a.envTemplate },
      { name: "vibeexit-migration/vercel.json", content: vercelJson + "\n" },
      { name: "vibeexit-migration/Dockerfile", content: dockerfile },
      { name: "vibeexit-migration/.dockerignore", content: "node_modules\n.git\n.env\n.env.local\ndist\n.next\n" },
      { name: "vibeexit-migration/.replit", content: replitToml },
      { name: "vibeexit-migration/MIGRATION-CHECKLIST.md", content: checklistMd }
    ];
  }

  function renderAudit(a) {
    document.getElementById("auditResults").style.display = "block";
    document.getElementById("auditMeta").textContent = `Scanned ${a.fileCount} text/config files locally from "${a.sourceName}" · Detected stack: ${a.framework} · 0 bytes uploaded.`;

    const domainHits = a.findings.filter(f => f.cat === "Dying Domain").length;
    const integrationHits = a.findings.filter(f => f.cat !== "Dying Domain").length;
    const placeholderEnvs = a.envList.filter(e => e.isPlaceholder).length;

    document.getElementById("statFiles").textContent = a.fileCount;
    document.getElementById("statDomains").textContent = domainHits;
    document.getElementById("statIntegrations").textContent = integrationHits;
    document.getElementById("statEnvs").textContent = `${placeholderEnvs} / ${a.envList.length}`;

    // Findings table
    const tbody = document.getElementById("findingsBody");
    tbody.innerHTML = a.findings.length
      ? a.findings.map(f => `
          <tr>
            <td><span class="pill ${f.severity === "HIGH" ? "pill-danger" : "pill-warn"}">${escapeHtml(f.cat)}</span></td>
            <td><code>${escapeHtml(f.file)}:${f.line}</code></td>
            <td><code>${escapeHtml(f.snippet)}</code></td>
            <td>${escapeHtml(f.fix)}</td>
          </tr>
        `).join("")
      : `<tr><td colspan="4" style="color:var(--good);">No hardcoded Rocket.new / created.app domains or broken webhook patterns detected.</td></tr>`;

    // Env table
    const envBody = document.getElementById("envBody");
    envBody.innerHTML = a.envList.length
      ? a.envList.map(e => `
          <tr>
            <td><code>${escapeHtml(e.key)}</code></td>
            <td><span class="pill ${e.isPlaceholder ? "pill-danger" : "pill-good"}">${e.isPlaceholder ? "Missing / Placeholder" : "Set"}</span></td>
            <td><code>${escapeHtml(e.files.join(", "))}</code></td>
          </tr>
        `).join("")
      : `<tr><td colspan="3" style="color:var(--muted);">No environment variables referenced.</td></tr>`;

    document.getElementById("envTemplatePreview").textContent = a.envTemplate;
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, m => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
  }

  // Realistic sample export (Rocket.new + Anything/Create.xyz common traps)
  function getSampleFiles() {
    return [
      {
        path: "package.json",
        content: JSON.stringify({ name: "saas-mvp-export", scripts: { dev: "next dev", build: "next build", start: "next start" }, dependencies: { next: "15.1.0", react: "19.0.0", stripe: "17.4.0" } }, null, 2)
      },
      {
        path: ".env.example",
        content: "DATABASE_URL=YOUR_POSTGRES_URL_HERE\nSTRIPE_SECRET_KEY=sk_test_placeholder\nSTRIPE_WEBHOOK_SECRET=whsec_placeholder\nNEXTAUTH_URL=https://my-saas.created.app\nGOOGLE_CLIENT_ID=changeme\nGOOGLE_CLIENT_SECRET=\n"
      },
      {
        path: "src/app/api/webhooks/stripe/route.ts",
        content: "import Stripe from 'stripe';\nconst stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);\nexport async function POST(req: Request) {\n  // Configured on https://app-demo.rocket.new/api/webhooks/stripe\n  const event = stripe.webhooks.constructEvent(await req.text(), req.headers.get('stripe-signature')!, process.env.STRIPE_WEBHOOK_SECRET!);\n  return Response.json({ ok: true, id: event.id });\n}\n"
      },
      {
        path: "src/lib/auth.ts",
        content: "export const authConfig = {\n  callbackUrl: 'https://my-saas.created.app/api/auth/callback/google',\n  redirect_uri: 'https://my-saas.created.app/api/auth/callback/google',\n  clientId: process.env.GOOGLE_CLIENT_ID,\n  dbUrl: process.env.DATABASE_URL,\n  supabaseUrl: process.env.SUPABASE_URL\n};\n"
      },
      {
        path: "src/components/Pricing.tsx",
        content: "export function Pricing() {\n  const apiBase = 'https://my-saas.created.app/api/checkout';\n  return `<a href='${apiBase}'>Upgrade</a>`;\n}\n"
      }
    ];
  }

  // File / ZIP drop handlers
  const dropZone = document.getElementById("dropZone");
  const zipInput = document.getElementById("zipInput");
  if (dropZone && zipInput) {
    dropZone.addEventListener("click", () => zipInput.click());
    dropZone.addEventListener("dragover", e => { e.preventDefault(); dropZone.classList.add("drag-over"); });
    dropZone.addEventListener("dragleave", () => dropZone.classList.remove("drag-over"));
    dropZone.addEventListener("drop", async e => {
      e.preventDefault();
      dropZone.classList.remove("drag-over");
      const file = e.dataTransfer.files[0];
      if (file) await handleInputFile(file);
    });
    zipInput.addEventListener("change", async e => {
      const file = e.target.files[0];
      if (file) await handleInputFile(file);
    });
  }

  async function handleInputFile(file) {
    try {
      if (file.name.toLowerCase().endsWith(".zip")) {
        const buf = await file.arrayBuffer();
        const files = await readZipFile(buf);
        if (files.length === 0) {
          alert("No readable text/config files found inside this ZIP.");
          return;
        }
        auditFiles(files, file.name);
      } else {
        const text = await file.text();
        auditFiles([{ path: file.name, content: text }], file.name);
      }
    } catch (err) {
      alert("Error reading archive: " + err.message);
    }
  }

  document.getElementById("loadSampleBtn").addEventListener("click", e => {
    e.stopPropagation();
    auditFiles(getSampleFiles(), "sample-rocket-anything-export.zip");
  });

  document.getElementById("copyEnvBtn").addEventListener("click", () => {
    const txt = document.getElementById("envTemplatePreview").textContent;
    navigator.clipboard.writeText(txt).then(() => {
      const btn = document.getElementById("copyEnvBtn");
      btn.textContent = "Copied!";
      setTimeout(() => { btn.textContent = "Copy .env.template"; }, 1600);
    });
  });

  document.getElementById("downloadBundleBtn").addEventListener("click", () => {
    if (!lastAudit) {
      alert("Run a scan first (or click Load Sample Export).");
      return;
    }
    if (!isPro) {
      alert("Unlock VibeExit Pro ($" + CONFIG.priceUsd + " one-time) to download the ready-to-deploy Vercel + Docker + Replit + Cutover Checklist ZIP bundle.");
      return;
    }
    const blob = buildStoredZip(buildMigrationFiles(lastAudit));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "vibeexit-migration-pack.zip";
    a.click();
  });

  document.getElementById("unlockProBtn").addEventListener("click", () => {
    const key = (document.getElementById("licenseKeyInput").value || "").trim();
    if (key.length >= 8 && /^[A-Za-z0-9\-_]+$/.test(key)) {
      isPro = true;
      localStorage.setItem("vibeexit_pro_unlocked", "1");
      applyConfig();
      alert("VibeExit Pro unlocked locally! You can now download the full Migration Bundle ZIP.");
    } else {
      alert("Please enter a valid SellApp license key (8+ alphanumeric characters).");
    }
  });
})();
