/* MultiTab for Reddit - vanilla JS PWA */
(() => {
  "use strict";

  const STORE_KEY = "multitab-reddit-v1";
  const DEFAULT_FAVS = ["popular", "all", "news", "technology", "askreddit", "pics", "funny", "gaming"];
  const SORTS = [
    { sort: "hot", label: "Hot" },
    { sort: "new", label: "New" },
    { sort: "rising", label: "Rising" },
    { sort: "top", t: "day", label: "Top · Today" },
    { sort: "top", t: "week", label: "Top · Week" },
    { sort: "top", t: "month", label: "Top · Month" },
    { sort: "top", t: "year", label: "Top · Year" },
    { sort: "top", t: "all", label: "Top · All time" },
  ];
  const REDLIB = ["https://redlib.hbubli.cc", "https://redlib.utilibre.org"];

  const $ = (sel, root = document) => root.querySelector(sel);
  const viewsEl = $("#views");
  const uid = () => "t" + Math.random().toString(36).slice(2, 9);

  let state = loadState();
  const viewEls = new Map();
  const loading = new Map();

  function defaultTab(route) {
    return { id: uid(), route: route || feedRoute("popular"), history: [], scroll: 0, posts: [], after: null, detail: null, error: null, sourceNote: "", fetchedAt: null };
  }
  function feedRoute(sub, sort = "hot", t = "") { return { kind: "feed", sub, sort, t: sort === "top" ? (t || "day") : "" }; }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const s = JSON.parse(raw);
        if (s && Array.isArray(s.tabs) && s.tabs.length) {
          s.tabs.forEach((t) => { t.history = t.history || []; t.posts = t.posts || []; });
          if (!s.tabs.some((t) => t.id === s.activeId)) s.activeId = s.tabs[0].id;
          s.favorites = s.favorites || DEFAULT_FAVS.slice();
          s.theme = s.theme || "dark";
          s.layout = s.layout || "card";
          return s;
        }
      }
    } catch (e) { /* ignore corrupt state */ }
    const first = defaultTab(feedRoute("popular"));
    const second = defaultTab(feedRoute("all"));
    return { tabs: [first, second], activeId: first.id, favorites: DEFAULT_FAVS.slice(), theme: "dark", layout: "card" };
  }

  let saveTimer = null;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify(state));
      } catch (e) {
        try {
          const slim = { ...state, tabs: state.tabs.map((t) => ({ ...t, posts: [], detail: null })) };
          localStorage.setItem(STORE_KEY, JSON.stringify(slim));
        } catch (e2) { /* give up */ }
      }
    }, 150);
  }

  const activeTab = () => state.tabs.find((t) => t.id === state.activeId) || state.tabs[0];

  function routeTitle(r) {
    if (!r) return "Reddit";
    if (r.kind === "feed") return "r/" + r.sub;
    if (r.kind === "search") return (r.sub ? "r/" + r.sub + " · " : "") + "\u201c" + r.q + "\u201d";
    if (r.kind === "user") return "u/" + r.user;
    if (r.kind === "post") return r.title ? r.title : "Post";
    return "Reddit";
  }
  function routeKind(r) {
    if (r.kind === "feed") return "r/" + r.sub + " · " + sortLabel(r);
    if (r.kind === "search") return "Search";
    if (r.kind === "user") return "User";
    if (r.kind === "post") return "Post · r/" + (r.sub || "");
    return "";
  }
  function sortLabel(r) {
    const s = SORTS.find((x) => x.sort === r.sort && (x.sort !== "top" || x.t === (r.t || "day")));
    return s ? s.label : "Hot";
  }
  function sameRoute(a, b) { return JSON.stringify(normRoute(a)) === JSON.stringify(normRoute(b)); }
  function normRoute(r) { const c = { ...r }; delete c.title; return c; }

  function parseRedditInput(text) {
    let s = (text || "").trim();
    if (!s) return null;
    const urlMatch = s.match(/reddit\.com(\/[^\s?#]*)/i);
    if (urlMatch) s = urlMatch[1];
    s = s.replace(/^\/+/, "");
    let m;
    if ((m = s.match(/^r\/([A-Za-z0-9_]+)(?:\/comments\/([a-z0-9]+))?/i))) {
      if (m[2]) return { kind: "post", sub: m[1], id: m[2], permalink: "/" + s.split("?")[0] };
      return feedRoute(m[1]);
    }
    if ((m = s.match(/^(?:u|user)\/([A-Za-z0-9_-]+)/i))) return { kind: "user", user: m[1] };
    if ((m = s.match(/^comments\/([a-z0-9]+)/i))) return { kind: "post", id: m[1], permalink: "/" + s };
    if (/^[A-Za-z0-9_]{2,21}$/.test(s)) return feedRoute(s);
    return { kind: "search", q: text.trim() };
  }

  // ---------- data ----------
  function cachePath(route, after) {
    if (route.kind === "feed") {
      let n = `data/feed/${route.sub.toLowerCase()}/${route.sort}`;
      if (route.sort === "top") n += "_" + (route.t || "day");
      if (after) n += "__" + after;
      return n + ".json";
    }
    if (route.kind === "post") return `data/post/${route.id}.json`;
    return null;
  }

  function redlibPath(route, after) {
    const enc = encodeURIComponent;
    if (route.kind === "feed") {
      let p = `/r/${enc(route.sub)}/${route.sort}`;
      const q = [];
      if (route.sort === "top") q.push("t=" + (route.t || "day"));
      if (after) q.push("after=" + enc(after));
      return p + (q.length ? "?" + q.join("&") : "");
    }
    if (route.kind === "search") {
      const base = route.sub ? `/r/${enc(route.sub)}/search` : "/search";
      const q = ["q=" + enc(route.q)];
      if (route.sub) q.push("restrict_sr=on");
      if (after) q.push("after=" + enc(after));
      return base + "?" + q.join("&");
    }
    if (route.kind === "user") return `/user/${enc(route.user)}` + (after ? "?after=" + enc(after) : "");
    if (route.kind === "post") return route.permalink || `/comments/${route.id}`;
    return "/r/popular";
  }

  function redditJsonUrl(route, after) {
    const enc = encodeURIComponent;
    let p = "";
    if (route.kind === "feed") {
      p = `/r/${enc(route.sub)}/${route.sort}.json?raw_json=1&limit=25`;
      if (route.sort === "top") p += "&t=" + (route.t || "day");
    } else if (route.kind === "search") {
      p = (route.sub ? `/r/${enc(route.sub)}` : "") + `/search.json?raw_json=1&limit=25&q=${enc(route.q)}` + (route.sub ? "&restrict_sr=1" : "");
    } else if (route.kind === "user") {
      p = `/user/${enc(route.user)}.json?raw_json=1&limit=25`;
    } else if (route.kind === "post") {
      p = (route.permalink || `/comments/${route.id}`).replace(/\/$/, "") + ".json?raw_json=1&limit=200";
    }
    if (after && route.kind !== "post") p += "&after=" + enc(after);
    return "https://www.reddit.com" + p;
  }

  async function fetchWithTimeout(url, ms = 9000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    try {
      return await fetch(url, { signal: ctrl.signal, credentials: "omit" });
    } finally {
      clearTimeout(timer);
    }
  }

  function mediaUrl(u) { return u ? String(u).replace(/&amp;/g, "&") : u; }
  function fmtNum(n) {
    if (n === undefined || n === null || n === "") return "";
    n = Number(n);
    if (isNaN(n)) return "";
    if (Math.abs(n) >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, "") + "k";
    return String(n);
  }
  function timeAgo(utc) {
    if (!utc) return "";
    const s = Math.max(1, Date.now() / 1000 - utc);
    if (s < 3600) return Math.floor(s / 60) + "m ago";
    if (s < 86400) return Math.floor(s / 3600) + "h ago";
    if (s < 86400 * 30) return Math.floor(s / 86400) + "d ago";
    return Math.floor(s / (86400 * 30)) + "mo ago";
  }
  function decodeEntities(s) { const t = document.createElement("textarea"); t.innerHTML = s; return t.value; }
  function escapeHtml(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

  function fromRedditPost(d) {
    const p = {
      id: d.id, title: d.title || "", permalink: d.permalink || "", subreddit: d.subreddit || "", author: d.author || "",
      created: d.created_utc ? new Date(d.created_utc * 1000).toUTCString() : "", createdText: timeAgo(d.created_utc),
      score: fmtNum(d.score), numComments: fmtNum(d.num_comments), flair: d.link_flair_text || "", bodyHtml: "",
      type: "text", images: [], video: null, poster: null, link: null, domain: d.domain || null, thumb: null, nsfw: !!d.over_18,
    };
    if (d.selftext_html) p.bodyHtml = decodeEntities(d.selftext_html);
    const preview = d.preview && d.preview.images && d.preview.images[0];
    if (d.is_gallery && d.media_metadata) {
      p.type = "gallery";
      const order = d.gallery_data && d.gallery_data.items ? d.gallery_data.items.map((i) => i.media_id) : Object.keys(d.media_metadata);
      order.forEach((id) => {
        const m = d.media_metadata[id];
        if (m && m.s) p.images.push({ src: mediaUrl(m.s.u || m.s.gif), caption: "" });
      });
    } else if (d.post_hint === "image" || /\.(jpe?g|png|gif|webp)$/i.test(d.url || "")) {
      p.type = "image";
      p.images.push({ src: mediaUrl(d.url), caption: "" });
    } else if (d.is_video && d.media && d.media.reddit_video) {
      p.type = "video";
      p.video = mediaUrl(d.media.reddit_video.fallback_url);
      p.poster = preview ? mediaUrl(preview.source.url) : null;
    } else if (!d.is_self && d.url) {
      p.type = "link";
      p.link = d.url;
    }
    if (preview) p.thumb = mediaUrl(preview.source.url);
    if (!p.thumb && p.images[0]) p.thumb = p.images[0].src;
    return p;
  }
  function fromRedditComments(list, postAuthor) {
    const out = [];
    (list || []).forEach((c) => {
      if (!c || c.kind !== "t1") return;
      const d = c.data;
      out.push({
        id: d.id, author: d.author, op: !!d.is_submitter || d.author === postAuthor, mod: d.distinguished === "moderator",
        score: fmtNum(d.score), createdText: timeAgo(d.created_utc), bodyHtml: d.body_html ? decodeEntities(d.body_html) : escapeHtml(d.body || ""),
        replies: d.replies && d.replies.data ? fromRedditComments(d.replies.data.children, postAuthor) : [],
      });
    });
    return out;
  }

  function absMedia(u) {
    if (!u) return null;
    u = u.replace(/&amp;/g, "&");
    if (u.startsWith("/img/")) {
      const name = u.slice(5);
      if (!name.includes("/") && /^[\w-]+\.(jpe?g|png|gif|webp)$/i.test(name)) return "https://i.redd.it/" + name;
    }
    if (u.startsWith("/")) return "https://redlib.utilibre.org" + u;
    return u;
  }
  function txt(el) { return el ? el.textContent.replace(/\s+/g, " ").trim() : ""; }
  function parseRedlibListing(htmlText) {
    const doc = new DOMParser().parseFromString(htmlText, "text/html");
    const posts = [];
    doc.querySelectorAll("#posts div.post").forEach((div) => {
      if (div.classList.contains("highlighted")) return;
      const p = parseRedlibPost(div);
      if (p.id && p.title) posts.push(p);
    });
    let after = null;
    doc.querySelectorAll("a[href*='after=']").forEach((a) => {
      if (a.textContent.trim().toUpperCase().startsWith("NEXT")) {
        const m = a.getAttribute("href").match(/after=([^&]+)/);
        if (m) after = m[1];
      }
    });
    return { posts, after };
  }
  function parseRedlibPost(div) {
    const titleEl = div.querySelector(".post_title");
    let title = "", permalink = "";
    if (titleEl) {
      const links = [...titleEl.querySelectorAll("a")].filter((a) => !a.classList.contains("post_flair"));
      if (links.length) { title = txt(links[0]); if ((links[0].getAttribute("href") || "").includes("/comments/")) permalink = links[0].getAttribute("href"); }
      else title = txt(titleEl);
    }
    const commentsA = div.querySelector(".post_comments");
    if (!permalink && commentsA) permalink = commentsA.getAttribute("href") || "";
    let id = div.getAttribute("id") || "";
    if (!id) { const m = permalink.match(/comments\/(\w+)/); if (m) id = m[1]; }
    const scoreEl = div.querySelector(".post_score");
    const created = div.querySelector(".created");
    const bodyMd = div.querySelector(".post_body .md");
    const p = {
      id, title, permalink, subreddit: txt(div.querySelector(".post_subreddit")).replace(/^r\//, ""),
      author: txt(div.querySelector(".post_author")).replace(/^u\//, ""),
      created: created ? created.getAttribute("title") || "" : "", createdText: txt(created),
      score: scoreEl && scoreEl.getAttribute("title") ? fmtNum(scoreEl.getAttribute("title")) : txt(scoreEl).replace("Upvotes", "").trim(),
      numComments: commentsA ? (commentsA.getAttribute("title") || txt(commentsA)).replace(" comments", "") : "",
      flair: txt(div.querySelector(".post_flair")), bodyHtml: bodyMd ? sanitize(bodyMd.innerHTML) : "",
      type: "text", images: [], video: null, poster: null, link: null, domain: null, thumb: null, nsfw: false,
    };
    const gallery = div.querySelector(".gallery");
    const imgA = div.querySelector("a.post_media_image");
    const video = div.querySelector("video");
    const thumbA = div.querySelector("a.post_thumbnail");
    if (gallery) {
      p.type = "gallery";
      gallery.querySelectorAll("figure").forEach((f) => {
        const a = f.querySelector("a"), img = f.querySelector("img");
        const src = (a && a.getAttribute("href")) || (img && img.getAttribute("src"));
        if (src) p.images.push({ src: absMedia(src), caption: txt(f.querySelector("figcaption")) });
      });
    } else if (imgA) {
      p.type = "image";
      const img = imgA.querySelector("img");
      p.images.push({ src: absMedia(imgA.getAttribute("href") || (img && img.getAttribute("src"))), caption: "" });
    } else if (video) {
      p.type = "video";
      p.video = absMedia(video.getAttribute("src"));
      p.poster = absMedia(video.getAttribute("poster"));
    } else if (thumbA) {
      const label = txt(thumbA.querySelector("span"));
      const href = (thumbA.getAttribute("href") || "").replace(/&amp;/g, "&");
      const img = thumbA.querySelector("img");
      if (img) p.thumb = absMedia(img.getAttribute("src"));
      if (label === "gallery") p.type = "gallery";
      else if (/^https?:/.test(href)) { p.type = "link"; p.link = href; p.domain = label; }
    }
    if (!p.thumb && p.images[0]) p.thumb = p.images[0].src;
    if (!p.thumb && p.poster) p.thumb = p.poster;
    return p;
  }
  function parseRedlibPostPage(htmlText) {
    const doc = new DOMParser().parseFromString(htmlText, "text/html");
    const div = doc.querySelector("div.post");
    if (!div) return null;
    const post = parseRedlibPost(div);
    const comments = [];
    doc.querySelectorAll("div.comment").forEach((c) => {
      const parent = c.parentElement;
      if (parent && parent.classList.contains("thread")) comments.push(parseRedlibComment(c, post.author));
    });
    return { post, comments };
  }
  function parseRedlibComment(div, postAuthor) {
    const a = div.querySelector("a.comment_author");
    const author = a ? txt(a).replace(/^u\//, "") : "[deleted]";
    const cls = a ? a.className : "";
    const scoreEl = div.querySelector("p.comment_score");
    const created = div.querySelector("summary .created");
    const md = div.querySelector(".comment_body .md");
    const c = {
      id: div.getAttribute("data-comment-id"), author, op: author.toLowerCase() === (postAuthor || "").toLowerCase(),
      mod: /moderator/.test(cls), score: scoreEl && scoreEl.getAttribute("title") ? fmtNum(scoreEl.getAttribute("title")) : txt(scoreEl),
      createdText: txt(created), bodyHtml: md ? sanitize(md.innerHTML) : "", replies: [],
    };
    const right = div.querySelector("details.comment_right");
    const replies = right ? right.querySelector("blockquote.replies") : null;
    if (replies) [...replies.children].forEach((ch) => { if (ch.classList && ch.classList.contains("comment")) c.replies.push(parseRedlibComment(ch, postAuthor)); });
    return c;
  }

  function sanitize(html) {
    const doc = new DOMParser().parseFromString("<div>" + html + "</div>", "text/html");
    const root = doc.body.firstElementChild;
    if (!root) return "";
    root.querySelectorAll("script,style,iframe,object,embed,form,input,button").forEach((n) => n.remove());
    root.querySelectorAll("*").forEach((el) => {
      [...el.attributes].forEach((attr) => {
        const n = attr.name.toLowerCase();
        if (n.startsWith("on") || n === "style" || n === "srcset") el.removeAttribute(attr.name);
        if ((n === "href" || n === "src") && /^\s*javascript:/i.test(attr.value)) el.removeAttribute(attr.name);
      });
      if (el.tagName === "A") {
        let href = el.getAttribute("href") || "";
        if (href.startsWith("/")) href = "https://www.reddit.com" + href;
        el.setAttribute("href", href);
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noopener noreferrer");
      }
    });
    return root.innerHTML;
  }

  // ---------- Reddit account ----------
  const REDDIT_CLIENT_ID = String((window.MULTITAB_CONFIG && window.MULTITAB_CONFIG.REDDIT_CLIENT_ID) || "").trim();
  const REDDIT_REDIRECT_URI = "https://phart4420-cmd.github.io/multitab-reddit/";
  const AUTH_KEY = "multitab-reddit-auth-v1";
  const OAUTH_STATE_KEY = "multitab-reddit-oauth-state-v1";

  function storageGet(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
  function storageRemove(key) { try { localStorage.removeItem(key); } catch (e) { /* ignore */ } }
  function readStoredAuth() {
    try {
      const a = JSON.parse(storageGet(AUTH_KEY) || "null");
      if (a && typeof a.accessToken === "string" && a.accessToken && Number(a.expiresAt) > 0 && REDDIT_CLIENT_ID && a.clientId === REDDIT_CLIENT_ID) return a;
    } catch (e) { /* ignore corrupt auth */ }
    return null;
  }
  let auth = readStoredAuth();
  let authGeneration = 0;
  let authMessage = "";
  let subscriptions = [];
  let subscriptionsStatus = "";
  let expiryTimer = null;
  let accountBooted = false;

  function isSignedIn() { return !!(auth && auth.accessToken && auth.expiresAt > Date.now()); }
  function persistAuth() {
    if (!auth) { storageRemove(AUTH_KEY); return; }
    localStorage.setItem(AUTH_KEY, JSON.stringify(auth));
  }

  function consumeOAuthCallback() {
    const hash = location.hash || "";
    if (hash.length < 2) return false;
    const params = new URLSearchParams(hash.slice(1));
    if (!params.has("access_token") && !(params.has("error") && params.has("state"))) return false;
    history.replaceState(null, "", location.pathname + location.search);
    let pending = null;
    try { pending = JSON.parse(storageGet(OAUTH_STATE_KEY) || "null"); } catch (e) { /* invalid pending login */ }
    storageRemove(OAUTH_STATE_KEY);
    if (!pending || !pending.state || params.get("state") !== pending.state || !pending.createdAt || Date.now() - pending.createdAt > 15 * 60 * 1000) {
      authMessage = "Reddit login could not be verified. Please try logging in again.";
      return true;
    }
    if (params.has("error")) {
      authMessage = params.get("error") === "access_denied" ? "Reddit login was cancelled." : "Reddit could not complete the login. Please try again.";
      return true;
    }
    const accessToken = params.get("access_token");
    const expiresIn = Number(params.get("expires_in"));
    const tokenType = params.get("token_type") || "bearer";
    if (!REDDIT_CLIENT_ID || pending.clientId !== REDDIT_CLIENT_ID || !accessToken || !Number.isFinite(expiresIn) || expiresIn <= 0 || tokenType.toLowerCase() !== "bearer") {
      authMessage = "Reddit returned an invalid login response. Please try again.";
      return true;
    }
    const next = { accessToken, expiresAt: Date.now() + expiresIn * 1000, scope: params.get("scope") || "", username: "", clientId: REDDIT_CLIENT_ID };
    try {
      localStorage.setItem(AUTH_KEY, JSON.stringify(next));
      auth = next;
      authGeneration++;
      authMessage = "";
      subscriptions = [];
      subscriptionsStatus = "";
    } catch (e) {
      authMessage = "Login could not be saved because browser storage is unavailable.";
    }
    return true;
  }

  function startLogin() {
    if (!REDDIT_CLIENT_ID) {
      authMessage = "Reddit login isn't set up yet. Add a Reddit client ID to config.js to enable it.";
      renderAccount();
      openDrawer();
      return;
    }
    try {
      const bytes = new Uint8Array(24);
      crypto.getRandomValues(bytes);
      const nonce = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      localStorage.setItem(OAUTH_STATE_KEY, JSON.stringify({ state: nonce, createdAt: Date.now(), clientId: REDDIT_CLIENT_ID }));
      try {
        const cur = activeTab();
        const el = viewEls.get(cur.id);
        if (el) cur.scroll = el.scrollTop;
        localStorage.setItem(STORE_KEY, JSON.stringify(state));
      } catch (e) { /* tab state is optional */ }
      const params = new URLSearchParams({
        client_id: REDDIT_CLIENT_ID,
        response_type: "token",
        state: nonce,
        redirect_uri: REDDIT_REDIRECT_URI,
        scope: "identity read mysubreddits",
      });
      location.assign("https://www.reddit.com/api/v1/authorize?" + params.toString());
    } catch (e) {
      authMessage = "Could not start Reddit login. Check that this browser allows site storage and try again.";
      renderAccount();
      openDrawer();
    }
  }

  function renderAccount() {
    const box = $("#reddit-account");
    if (!box) return;
    box.innerHTML = "";
    if (isSignedIn()) {
      const row = document.createElement("div");
      row.className = "account-row";
      const name = document.createElement("button");
      name.type = "button";
      name.className = "account-name";
      name.textContent = auth.username ? "u/" + auth.username : "Signed in to Reddit";
      name.disabled = !auth.username;
      name.addEventListener("click", () => {
        if (isSignedIn() && auth.username) { navigate(activeTab(), { kind: "user", user: auth.username }); closeDrawer(); }
      });
      const out = document.createElement("button");
      out.type = "button";
      out.className = "pill-btn";
      out.id = "btn-reddit-logout";
      out.textContent = "Log out";
      out.addEventListener("click", () => endSession("You have logged out of Reddit."));
      row.append(name, out);
      box.appendChild(row);
    } else {
      const login = document.createElement("button");
      login.type = "button";
      login.id = "btn-reddit-login";
      login.className = "pill-btn primary account-login";
      login.textContent = "Log in with Reddit";
      login.addEventListener("click", startLogin);
      box.appendChild(login);
      if (!REDDIT_CLIENT_ID && !authMessage) {
        const p = document.createElement("p");
        p.className = "account-message";
        p.textContent = "Reddit login isn't set up yet.";
        box.appendChild(p);
      }
    }
    if (authMessage) {
      const p = document.createElement("p");
      p.className = "account-message";
      p.textContent = authMessage;
      box.appendChild(p);
    }
    renderSubscriptions();
    const hint = $("#add-sub-hint");
    if (hint) hint.textContent = isSignedIn()
      ? "Any subreddit loads live while you're logged in."
      : "Saved subreddits stay in Favorites. Log in with Reddit to load any subreddit live.";
  }

  function renderSubscriptions() {
    const section = $("#subscriptions-section");
    const list = $("#subscriptions-list");
    if (!section || !list) return;
    section.hidden = !isSignedIn();
    list.innerHTML = "";
    if (!isSignedIn()) return;
    if (subscriptions.length) {
      subscriptions.forEach((s) => list.appendChild(chip("r/" + s, feedRoute(s))));
    } else {
      const p = document.createElement("span");
      p.className = "muted small";
      p.textContent = subscriptionsStatus || "Loading your subreddits…";
      list.appendChild(p);
    }
  }

  function scheduleExpiry() {
    clearTimeout(expiryTimer);
    expiryTimer = null;
    if (!auth) return;
    const delay = Math.max(0, auth.expiresAt - Date.now());
    expiryTimer = setTimeout(checkExpiry, Math.min(delay + 50, 2147483647));
  }

  function clearTabContent() {
    state.tabs.forEach((t) => {
      loading.delete(t.id);
      t.posts = [];
      t.detail = null;
      t.after = null;
      t.error = null;
      t.sourceNote = "";
      t.fetchedAt = null;
      t.loading = false;
      t.loadingMore = false;
      t.privateData = false;
    });
    lastClosed = null;
    $("#toast").hidden = true;
    $("#lightbox").hidden = true;
    const lbContent = $("#lightbox");
    if (lbContent) lbContent.querySelectorAll("img").forEach((img) => img.removeAttribute("src"));
  }

  function resetViewsForAuth() {
    clearTabContent();
    state.authData = isSignedIn();
    if (!accountBooted) return;
    renderAccount();
    renderAll();
    if (!$("#drawer").hidden) renderDrawer();
    if (!$("#switcher").hidden) renderSwitcher();
    state.tabs.forEach((t) => loadTab(t, { restoreScroll: t.scroll || 0 }));
    flushState();
  }

  function flushState() {
    clearTimeout(saveTimer);
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
    catch (e) {
      try {
        const slim = { ...state, tabs: state.tabs.map((t) => ({ ...t, posts: [], detail: null, after: null })) };
        localStorage.setItem(STORE_KEY, JSON.stringify(slim));
      } catch (e2) { try { localStorage.removeItem(STORE_KEY); } catch (e3) { /* ignore */ } }
    }
  }

  function endSession(message) {
    auth = null;
    authGeneration++;
    storageRemove(AUTH_KEY);
    storageRemove(OAUTH_STATE_KEY);
    subscriptions = [];
    subscriptionsStatus = "";
    authMessage = message || "";
    scheduleExpiry();
    resetViewsForAuth();
  }

  function checkExpiry() {
    if (auth && auth.expiresAt <= Date.now()) {
      endSession("Your Reddit session expired. Log in again to load live Reddit.");
      return;
    }
    scheduleExpiry();
  }

  async function oauthFetch(pathOrUrl) {
    checkExpiry();
    if (!isSignedIn()) {
      const e = new Error("Log in with Reddit to continue.");
      e.status = 401;
      throw e;
    }
    const url = new URL(pathOrUrl, "https://oauth.reddit.com");
    if (url.origin !== "https://oauth.reddit.com") throw new Error("Invalid Reddit API address");
    const generation = authGeneration;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      const res = await fetch(url.href, {
        signal: ctrl.signal,
        credentials: "omit",
        cache: "no-store",
        headers: { Authorization: "Bearer " + auth.accessToken },
      });
      if (generation !== authGeneration) throw sessionChanged();
      if (res.status === 401) {
        endSession("Your Reddit session expired or was revoked. Log in again to load live Reddit.");
        const e = new Error("Your Reddit session expired. Log in again.");
        e.status = 401;
        throw e;
      }
      if (!res.ok) {
        let message = "Reddit could not load this page (error " + res.status + ").";
        if (res.status === 403) message = "Reddit denied access to this page. The community may be private, banned, or restricted.";
        else if (res.status === 404) message = "Reddit couldn't find this page. Check the subreddit name or try another page.";
        else if (res.status === 429) message = "Reddit is limiting requests right now. Wait a minute and try again.";
        const e = new Error(message);
        e.status = res.status;
        try {
          const body = await res.json();
          if (body && body.reason === "private") e.message = "This subreddit is private, and your Reddit account doesn't have access.";
          else if (body && body.reason === "banned") e.message = "This subreddit has been banned.";
        } catch (ignore) { /* no JSON body */ }
        if (generation !== authGeneration) throw sessionChanged();
        throw e;
      }
      const json = await res.json();
      if (generation !== authGeneration) throw sessionChanged();
      return json;
    } finally {
      clearTimeout(timer);
    }
  }

  function sessionChanged() {
    const e = new Error("Reddit session changed.");
    e.sessionChanged = true;
    return e;
  }

  async function loadAccount() {
    if (!isSignedIn()) return;
    const generation = authGeneration;
    const me = oauthFetch("/api/v1/me?raw_json=1").then((data) => {
      if (generation !== authGeneration) return;
      if (!data || typeof data.name !== "string" || !data.name) {
        endSession("Reddit did not return your account. Please log in again.");
        return;
      }
      auth.username = data.name;
      try { persistAuth(); } catch (e) { /* keep in memory */ }
      renderAccount();
    }).catch((e) => {
      if (generation !== authGeneration || e.sessionChanged) return;
      authMessage = "Could not load your Reddit username. You can refresh the page to try again.";
      renderAccount();
    });

    const subs = (async () => {
      const found = [];
      const seen = new Set();
      const cursors = new Set();
      let after = "";
      subscriptionsStatus = "";
      renderSubscriptions();
      try {
        for (let page = 0; page < 20; page++) {
          const q = new URLSearchParams({ limit: "100", raw_json: "1" });
          if (after) q.set("after", after);
          const json = await oauthFetch("/subreddits/mine/subscriber?" + q.toString());
          if (generation !== authGeneration) return;
          const children = json && json.data && Array.isArray(json.data.children) ? json.data.children : [];
          children.forEach((c) => {
            const s = c && c.data && c.data.display_name;
            if (s && /^[A-Za-z0-9_]+$/.test(s) && !seen.has(s.toLowerCase())) {
              seen.add(s.toLowerCase());
              found.push(s);
            }
          });
          after = json && json.data && json.data.after;
          if (!after || cursors.has(after)) break;
          cursors.add(after);
        }
        subscriptions = found.sort((a, b) => a.localeCompare(b));
        subscriptionsStatus = subscriptions.length ? "" : "You aren't subscribed to any subreddits yet.";
      } catch (e) {
        if (generation !== authGeneration || e.sessionChanged) return;
        subscriptions = found.sort((a, b) => a.localeCompare(b));
        subscriptionsStatus = "Could not load your subscribed subreddits. Refresh to try again.";
      }
      renderSubscriptions();
    })();
    await Promise.all([me, subs]);
  }

  function oauthUrl(route, after) {
    if (route.kind === "post") {
      if (!/^[a-z0-9]+$/i.test(String(route.id || ""))) throw new Error("Invalid Reddit post");
      const sub = route.sub && /^[A-Za-z0-9_]+$/.test(route.sub) ? "/r/" + encodeURIComponent(route.sub) : "";
      return "https://oauth.reddit.com" + sub + "/comments/" + encodeURIComponent(route.id) + ".json?raw_json=1&limit=200";
    }
    if (route.kind === "user") {
      const q = new URLSearchParams({ raw_json: "1", limit: "25" });
      if (after) q.set("after", after);
      return "https://oauth.reddit.com/user/" + encodeURIComponent(route.user) + "/submitted.json?" + q.toString();
    }
    const anon = redditJsonUrl(route, after);
    if (!anon.startsWith("https://www.reddit.com/")) throw new Error("Invalid Reddit route");
    return "https://oauth.reddit.com" + anon.slice("https://www.reddit.com".length);
  }

  function parseRedditJson(route, json) {
    if (route.kind === "post" && Array.isArray(json) && json[0] && json[1] && json[0].data && json[1].data && json[0].data.children && json[0].data.children[0]) {
      const post = fromRedditPost(json[0].data.children[0].data);
      return { detail: { post, comments: fromRedditComments(json[1].data.children, post.author) }, source: "reddit" };
    }
    if (route.kind !== "post" && json && json.data && Array.isArray(json.data.children)) {
      return { posts: json.data.children.filter((c) => c.kind === "t3").map((c) => fromRedditPost(c.data)), after: json.data.after, source: "reddit" };
    }
    throw new Error("Reddit returned an unexpected response.");
  }

  async function loadSnapshot(route, after, errors) {
    const cp = cachePath(route, after);
    if (cp) {
      try {
        const res = await fetchWithTimeout(cp + "?v=" + Math.floor(Date.now() / 600000), 10000);
        if (res.ok) {
          const json = await res.json();
          if (route.kind === "post") return { detail: { post: json.post, comments: json.comments || [] }, source: "snapshot", fetchedAt: json.fetchedAt };
          return { posts: json.posts || [], after: json.after || null, source: "snapshot", fetchedAt: json.fetchedAt };
        }
        errors.push("snapshot " + res.status);
      } catch (e) { errors.push("snapshot unavailable"); }
    }
    if (route.kind === "search" && !after) {
      const hits = await searchCache(route.q, route.sub);
      if (hits.length) return { posts: hits, after: null, source: "snapshot-search" };
    }
    if (route.kind === "user" && !after) {
      const hits = await searchCache("", route.user, true);
      if (hits.length) return { posts: hits, after: null, source: "snapshot-search" };
    }
    return null;
  }

  async function loadRoute(route, after) {
    const errors = [];
    checkExpiry();
    if (isSignedIn()) {
      const generation = authGeneration;
      try {
        const json = await oauthFetch(oauthUrl(route, after));
        return { ...parseRedditJson(route, json), authenticated: true };
      } catch (e) {
        if (e.sessionChanged) throw e;
        if (e.status === 401) {
          const current = authGeneration;
          const snap = await loadSnapshot(route, after, errors);
          if (current !== authGeneration) throw sessionChanged();
          if (snap) return snap;
          throw e;
        }
        if (generation !== authGeneration) throw sessionChanged();
        // Show Reddit's answer for private or missing communities. For temporary failures, use a saved snapshot if available.
        if (!e.status || e.status === 429 || e.status >= 500) {
          const snap = await loadSnapshot(route, after, errors);
          if (generation !== authGeneration) throw sessionChanged();
          if (snap) return { ...snap, liveError: e.status ? e.message : "Live Reddit is unavailable right now." };
        }
        if (!e.status && e.name !== "AbortError" && !(e instanceof TypeError)) throw e;
        if (!e.status) throw new Error("Live Reddit is unavailable right now. Check your connection and try again.");
        throw e;
      }
    }

    try {
      const res = await fetchWithTimeout(redditJsonUrl(route, after), 6000);
      if (res.ok) {
        const json = await res.json();
        if (route.kind === "post" && Array.isArray(json)) {
          const post = fromRedditPost(json[0].data.children[0].data);
          return { detail: { post, comments: fromRedditComments(json[1].data.children, post.author) }, source: "reddit" };
        }
        if (json && json.data && Array.isArray(json.data.children)) {
          return { posts: json.data.children.filter((c) => c.kind === "t3").map((c) => fromRedditPost(c.data)), after: json.data.after, source: "reddit" };
        }
      } else errors.push("reddit " + res.status);
    } catch (e) { errors.push("reddit blocked"); }

    for (const base of REDLIB) {
      try {
        const res = await fetchWithTimeout(base + redlibPath(route, after), 6000);
        if (!res.ok) { errors.push("mirror " + res.status); continue; }
        const text = await res.text();
        if (/Making sure you|Checking your browser/.test(text.slice(0, 3000))) { errors.push("mirror bot check"); continue; }
        if (route.kind === "post") {
          const d = parseRedlibPostPage(text);
          if (d) return { detail: d, source: "redlib" };
        } else {
          const d = parseRedlibListing(text);
          if (d.posts.length) return { ...d, source: "redlib" };
        }
      } catch (e) { errors.push("mirror unreachable"); }
    }

    const snapshot = await loadSnapshot(route, after, errors);
    if (snapshot) return snapshot;
    const err = new Error("Could not load Reddit data");
    err.details = errors;
    throw err;
  }

  let cacheIndexPromise = null;
  function getIndex() {
    if (!cacheIndexPromise) {
      cacheIndexPromise = fetch("data/index.json?v=" + Math.floor(Date.now() / 600000)).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    }
    return cacheIndexPromise;
  }
  async function searchCache(q, scope, byAuthor = false) {
    const idx = await getIndex();
    if (!idx) return [];
    const terms = (q || "").toLowerCase().split(/\s+/).filter(Boolean);
    const seen = new Set();
    const out = [];
    const files = (idx.feeds || []).map((f) => "data/" + f + ".json");
    const results = await Promise.all(files.map((f) => fetch(f).then((r) => (r.ok ? r.json() : null)).catch(() => null)));
    results.forEach((feed) => {
      ((feed && feed.posts) || []).forEach((p) => {
        if (seen.has(p.id)) return;
        if (scope && !byAuthor && (p.subreddit || "").toLowerCase() !== scope.toLowerCase()) return;
        if (scope && byAuthor && (p.author || "").toLowerCase() !== scope.toLowerCase()) return;
        const hay = (p.title + " " + p.subreddit + " " + p.author + " " + (p.bodyHtml || "").replace(/<[^>]+>/g, " ")).toLowerCase();
        if (terms.every((t) => hay.includes(t))) { seen.add(p.id); out.push(p); }
      });
    });
    return out;
  }

  // ---------- rendering ----------
  function applyPrefs() {
    document.documentElement.setAttribute("data-theme", state.theme);
    document.body.classList.remove("layout-card", "layout-compact", "layout-grid");
    document.body.classList.add("layout-" + state.layout);
    $('meta[name="theme-color"]').setAttribute("content", state.theme === "light" ? "#ffffff" : "#0e0f12");
    document.querySelectorAll("[data-theme-choice]").forEach((b) => b.classList.toggle("on", b.dataset.themeChoice === state.theme));
    document.querySelectorAll("[data-layout]").forEach((b) => b.classList.toggle("on", b.dataset.layout === state.layout));
  }

  function ensureView(tab) {
    let el = viewEls.get(tab.id);
    if (!el) {
      el = document.createElement("section");
      el.className = "view";
      el.dataset.tab = tab.id;
      el.addEventListener("scroll", () => {
        if (tab.id === state.activeId) { tab.scroll = el.scrollTop; save(); }
        maybeInfinite(tab, el);
      }, { passive: true });
      viewsEl.appendChild(el);
      viewEls.set(tab.id, el);
    }
    return el;
  }

  function renderTabs() {
    const strip = $("#tabstrip");
    strip.innerHTML = "";
    state.tabs.forEach((t) => {
      const pill = document.createElement("div");
      pill.className = "tab-pill" + (t.id === state.activeId ? " active" : "");
      pill.setAttribute("role", "tab");
      pill.innerHTML = `<span class="tab-label"></span><button class="tab-x" aria-label="Close tab">×</button>`;
      pill.querySelector(".tab-label").textContent = routeTitle(t.route);
      pill.addEventListener("click", (e) => {
        if (e.target.closest(".tab-x")) { closeTab(t.id); return; }
        switchTab(t.id);
      });
      strip.appendChild(pill);
    });
    const add = document.createElement("button");
    add.className = "tab-pill add";
    add.textContent = "+ New";
    add.addEventListener("click", () => newTab(feedRoute("popular"), true));
    strip.appendChild(add);
    const activePill = strip.querySelector(".tab-pill.active");
    if (activePill) activePill.scrollIntoView({ inline: "nearest", block: "nearest" });
    $("#tab-count").textContent = state.tabs.length;
    const tab = activeTab();
    $("#route-title").textContent = routeTitle(tab.route);
    $("#btn-back").disabled = !(tab.history && tab.history.length);
    document.title = routeTitle(tab.route) + " · MultiTab for Reddit";
  }

  function showActiveView() {
    state.tabs.forEach((t) => {
      const el = ensureView(t);
      el.classList.toggle("hidden-view", t.id !== state.activeId);
    });
    [...viewEls.keys()].forEach((id) => {
      if (!state.tabs.some((t) => t.id === id)) { viewEls.get(id).remove(); viewEls.delete(id); }
    });
  }

  function renderTab(tab) {
    const el = ensureView(tab);
    if (tab.route.kind === "post") renderDetail(tab, el);
    else renderFeed(tab, el);
    el.dataset.rendered = "1";
  }

  function renderAll() {
    applyPrefs();
    renderTabs();
    showActiveView();
    state.tabs.forEach((t) => {
      const el = viewEls.get(t.id);
      renderTab(t);
      el.scrollTop = t.scroll || 0;
    });
  }

  function headingFor(r) {
    if (r.kind === "search") return "Search: " + r.q + (r.sub ? " in r/" + r.sub : "");
    return routeTitle(r);
  }

  function feedHeaderHtml(tab) {
    const r = tab.route;
    const isFav = r.kind === "feed" && state.favorites.map((f) => f.toLowerCase()).includes(r.sub.toLowerCase());
    const canSort = r.kind === "feed";
    return `<div class="feed-head">
        <span class="feed-name"></span>
        <span class="spacer"></span>
        ${r.kind === "feed" ? `<button class="star-btn ${isFav ? "on" : ""}" data-act="fav" aria-label="Favorite subreddit">${isFav ? "★" : "☆"}</button>` : ""}
        ${canSort ? `<button class="sort-btn" data-act="toggle-sort">${escapeHtml(sortLabel(r))} ▾</button>` : ""}
        <button class="sort-btn" data-act="dup" title="Duplicate this tab">⧉</button>
      </div>
      ${canSort && tab.sortOpen ? `<div class="sort-menu">${SORTS.map((s) => `<button data-sort="${s.sort}" data-t="${s.t || ""}" class="${s.sort === r.sort && (s.sort !== "top" || (s.t || "day") === (r.t || "day")) ? "on" : ""}">${s.label}</button>`).join("")}</div>` : ""}`;
  }

  function renderFeed(tab, el) {
    const keepScroll = el.scrollTop;
    let html = feedHeaderHtml(tab);
    if (tab.sourceNote) html += `<div class="note">${escapeHtml(tab.sourceNote)}</div>`;
    if (tab.loading && !tab.posts.length) {
      html += `<div class="state"><div class="spinner"></div>Loading ${escapeHtml(headingFor(tab.route))}…</div>`;
    } else if (tab.error && !tab.posts.length) {
      html += errorHtml(tab);
    } else if (!tab.posts.length) {
      html += `<div class="state"><h3>No posts found</h3><p>Try another subreddit or search.</p></div>`;
    } else {
      html += `<div class="posts">${tab.posts.map((p, i) => cardHtml(p, i)).join("")}</div>`;
      if (tab.after) html += `<div class="load-more"><button class="pill-btn" data-act="more">${tab.loadingMore ? "Loading…" : "Load more"}</button></div>`;
      else html += `<div class="state">You've reached the end.</div>`;
    }
    el.innerHTML = html;
    const nameEl = el.querySelector(".feed-name");
    if (nameEl) nameEl.textContent = headingFor(tab.route);
    el.scrollTop = keepScroll;
  }

  function errorHtml(tab) {
    const r = tab.route;
    const redditUrl = "https://www.reddit.com" + redlibPath(r);
    const what = r.kind === "post" ? "this post" : headingFor(r);
    let why = "This page isn't in the saved snapshot.";
    if (r.kind === "feed") why = "There's no saved snapshot for " + routeTitle(r) + " with this sort.";
    if (r.kind === "post") why = "This post's comments aren't in the saved snapshot yet.";
    if (r.kind === "search") why = "Nothing in the saved snapshot matched this search.";
    if (r.kind === "user") why = "No posts by this user are in the saved snapshot.";
    const signed = isSignedIn();
    const message = signed
      ? ((tab.error && tab.error !== "Could not load Reddit data") ? tab.error : "Live Reddit could not load this page. Try again.")
      : why + " Logging in with Reddit lets you load any subreddit live, along with posts, comments, search, and user pages.";
    return `<div class="state">
      <h3>Couldn't load ${escapeHtml(what)}</h3>
      <p>${escapeHtml(message)}</p>
      <div class="row">
        ${signed ? "" : '<button class="pill-btn primary" data-act="login">Log in with Reddit</button>'}
        <button class="pill-btn ${signed ? "primary" : ""}" data-act="retry">Retry</button>
        <a class="pill-btn" href="${escapeHtml(redditUrl)}" target="_blank" rel="noopener">Open on Reddit</a>
      </div>
    </div>`;
  }

  function cardHtml(p, i) {
    const grid = state.layout === "grid";
    let media = "";
    if (grid) {
      media = `<div class="grid-thumb" data-act="open" data-i="${i}">${p.thumb ? `<img loading="lazy" src="${escapeHtml(p.thumb)}" alt="">` : `<span>${escapeHtml(p.type === "text" ? "Text" : p.domain || p.type)}</span>`}</div>`;
    } else if (p.type === "image" && p.images && p.images[0]) {
      media = `<div class="media"><img loading="lazy" src="${escapeHtml(p.images[0].src)}" alt="" data-act="zoom" data-i="${i}"></div>`;
    } else if (p.type === "gallery" && p.images && p.images.length) {
      media = galleryHtml(p, i);
    } else if (p.type === "gallery" && p.thumb) {
      media = `<div class="media"><img loading="lazy" src="${escapeHtml(p.thumb)}" alt="" data-act="open" data-i="${i}"><span class="badge">Gallery</span></div>`;
    } else if (p.type === "video") {
      media = `<div class="media">${p.poster ? `<img loading="lazy" src="${escapeHtml(p.poster)}" alt="" data-act="open" data-i="${i}">` : ""}<span class="badge">▶ Video</span></div>`;
    } else if (p.type === "link" && p.link) {
      media = `<a class="link-card" href="${escapeHtml(p.link)}" target="_blank" rel="noopener noreferrer">${p.thumb ? `<img loading="lazy" src="${escapeHtml(p.thumb)}" alt="">` : ""}<div style="min-width:0"><div class="domain">${escapeHtml(p.domain || "")}</div><div class="url">${escapeHtml(p.link)}</div></div></a>`;
    }
    const body = !grid && p.bodyHtml ? `<div class="md">${sanitize(p.bodyHtml)}</div>` : "";
    return `<article class="card" data-i="${i}">
      <div class="card-meta">
        <button class="sub-link" data-act="sub" data-i="${i}">r/${escapeHtml(p.subreddit)}</button><span class="dot">·</span>
        <button class="user-link" data-act="user" data-i="${i}">u/${escapeHtml(p.author)}</button><span class="dot">·</span>
        <span>${escapeHtml(p.createdText || "")}</span>
        ${p.flair ? `<span class="flair">${escapeHtml(p.flair)}</span>` : ""}
        ${p.nsfw ? `<span class="flair">NSFW</span>` : ""}
      </div>
      <h2 class="card-title"><a href="#" data-act="open" data-i="${i}">${escapeHtml(p.title)}</a></h2>
      ${media}
      ${body}
      <div class="card-actions">
        <span class="stat">▲ ${escapeHtml(p.score || "·")}</span>
        <button class="act" data-act="open" data-i="${i}">💬 ${escapeHtml(p.numComments || "")}</button>
        <span class="spacer"></span>
        <button class="act primary" data-act="newtab" data-i="${i}" aria-label="Open in new tab">
          <svg viewBox="0 0 24 24"><rect x="4" y="4" width="12" height="12" rx="2"/><path d="M9 15h9a2 2 0 0 0 2-2V6"/><path d="M12 9h4v4"/></svg>
          New tab
        </button>
      </div>
    </article>`;
  }

  function galleryHtml(p, i) {
    return `<div class="media" style="display:block;position:relative"><div class="gallery">${p.images.map((im, k) => `<figure><img loading="lazy" src="${escapeHtml(im.src)}" alt="${escapeHtml(im.caption || "")}" data-act="zoom" data-i="${i}" data-k="${k}"></figure>`).join("")}</div><span class="gallery-count">1 / ${p.images.length}</span></div>`;
  }

  function renderDetail(tab, el) {
    const keepScroll = el.scrollTop;
    const d = tab.detail;
    let html = `<div class="feed-head"><button class="sort-btn" data-act="back">‹ Back</button><span class="feed-name">Comments</span><span class="spacer"></span><button class="sort-btn" data-act="dup" title="Duplicate this tab">⧉</button></div>`;
    if (tab.loading && !d) html += `<div class="state"><div class="spinner"></div>Loading post…</div>`;
    else if (!d) html += errorHtml(tab);
    else {
      const p = d.post;
      let media = "";
      if (p.type === "gallery" && p.images && p.images.length) media = galleryHtml(p, -1);
      else if (p.images && p.images.length) media = `<div class="media"><img src="${escapeHtml(p.images[0].src)}" alt="" data-act="zoom" data-i="-1"></div>`;
      else if (p.type === "video") media = `<div class="media">${p.poster ? `<img src="${escapeHtml(p.poster)}" alt="">` : ""}<span class="badge">▶ Video · <a style="color:#fff" target="_blank" rel="noopener" href="https://www.reddit.com${escapeHtml(p.permalink)}">watch on Reddit</a></span></div>`;
      else if (p.type === "link" && p.link) media = `<a class="link-card" href="${escapeHtml(p.link)}" target="_blank" rel="noopener noreferrer">${p.thumb ? `<img src="${escapeHtml(p.thumb)}" alt="">` : ""}<div style="min-width:0"><div class="domain">${escapeHtml(p.domain || "")}</div><div class="url">${escapeHtml(p.link)}</div></div></a>`;
      const count = countComments(d.comments);
      html += `<div class="detail"><article class="card">
        <div class="card-meta">
          <button class="sub-link" data-act="dsub">r/${escapeHtml(p.subreddit)}</button><span class="dot">·</span>
          <button class="user-link" data-act="duser">u/${escapeHtml(p.author)}</button><span class="dot">·</span>
          <span>${escapeHtml(p.createdText || "")}</span>${p.flair ? `<span class="flair">${escapeHtml(p.flair)}</span>` : ""}
        </div>
        <h1 class="card-title">${escapeHtml(p.title)}</h1>
        ${media}
        ${p.bodyHtml ? `<div class="md">${sanitize(p.bodyHtml)}</div>` : ""}
        <div class="card-actions"><span class="stat">▲ ${escapeHtml(p.score || "·")}</span><span class="stat">💬 ${escapeHtml(p.numComments || String(count))}</span><span class="spacer"></span>
          <a class="act" target="_blank" rel="noopener" href="https://www.reddit.com${escapeHtml(p.permalink)}">Reddit ↗</a></div>
      </article>
      <div class="comments-head"><span>${count} comments</span><span class="muted" style="font-weight:500;font-size:12px">Tap a thread line to collapse</span></div>
      <div class="comments">${d.comments.map((c) => commentHtml(c, 0)).join("") || `<div class="state">No comments loaded.</div>`}</div></div>`;
    }
    el.innerHTML = html;
    el.scrollTop = keepScroll;
  }

  function countComments(list) { return (list || []).reduce((n, c) => n + 1 + countComments(c.replies), 0); }

  function commentHtml(c, depth) {
    return `<div class="comment depth-${Math.min(depth, 6)}" data-cid="${escapeHtml(c.id || "")}">
      <div class="thread-line" data-act="collapse" title="Collapse thread"></div>
      <div class="c-main">
        <div class="c-meta" data-act="collapse">
          <button class="author" data-act="cuser" data-user="${escapeHtml(c.author)}">${escapeHtml(c.author)}</button>
          ${c.op ? `<span class="badge-op">OP</span>` : ""}${c.mod ? `<span class="badge-mod">MOD</span>` : ""}
          <span>▲ ${escapeHtml(c.score || "·")}</span><span>${escapeHtml(c.createdText || "")}</span>
        </div>
        <div class="c-body md">${sanitize(c.bodyHtml || "")}</div>
        ${c.replies && c.replies.length ? `<div class="replies">${c.replies.map((r) => commentHtml(r, depth + 1)).join("")}</div>` : ""}
      </div>
    </div>`;
  }

  // ---------- navigation ----------
  function navigate(tab, route, opts = {}) {
    if (!opts.replace && tab.route && !sameRoute(tab.route, route)) {
      tab.history.push({ route: tab.route, scroll: tab.scroll || 0 });
      if (tab.history.length > 30) tab.history.shift();
    }
    tab.route = route;
    tab.scroll = 0;
    tab.posts = [];
    tab.after = null;
    tab.detail = null;
    tab.error = null;
    tab.sourceNote = "";
    tab.sortOpen = false;
    const el = ensureView(tab);
    el.scrollTop = 0;
    renderTab(tab);
    renderTabs();
    save();
    loadTab(tab);
  }

  function goBack(tab) {
    if (!tab.history.length) return;
    const prev = tab.history.pop();
    tab.route = prev.route;
    tab.posts = [];
    tab.detail = null;
    tab.after = null;
    tab.error = null;
    tab.sourceNote = "";
    tab.scroll = prev.scroll || 0;
    renderTab(tab);
    renderTabs();
    loadTab(tab, { restoreScroll: prev.scroll || 0 });
    save();
  }

  async function loadTab(tab, opts = {}) {
    checkExpiry();
    const generation = authGeneration;
    const token = Symbol();
    loading.set(tab.id, token);
    tab.loading = true;
    tab.loadingMore = false;
    tab.error = null;
    renderTab(tab);
    try {
      const res = await loadRoute(tab.route, null);
      if (loading.get(tab.id) !== token || generation !== authGeneration) return;
      tab.privateData = !!res.authenticated;
      if (tab.route.kind === "post") {
        tab.detail = res.detail;
        if (res.detail && res.detail.post && !tab.route.title) tab.route.title = res.detail.post.title;
        if (res.detail && res.detail.post && !tab.route.sub) tab.route.sub = res.detail.post.subreddit;
      } else {
        tab.posts = res.posts || [];
        tab.after = res.after || null;
      }
      tab.fetchedAt = res.fetchedAt || null;
      tab.sourceNote = sourceNote(res);
    } catch (e) {
      if (loading.get(tab.id) !== token || generation !== authGeneration) return;
      tab.error = e.message || "Failed";
    } finally {
      if (loading.get(tab.id) === token) {
        tab.loading = false;
        renderTab(tab);
        const el = ensureView(tab);
        const target = opts.restoreScroll !== undefined ? opts.restoreScroll : (tab.scroll || 0);
        requestAnimationFrame(() => { el.scrollTop = target; });
        renderTabs();
        save();
        if (!$("#switcher").hidden) renderSwitcher();
      }
    }
  }

  function sourceNote(res) {
    if (res.liveError) return res.liveError + " Showing a saved snapshot." + (res.fetchedAt ? " Updated " + new Date(res.fetchedAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + "." : "");
    if (res.authenticated) return "Live from Reddit";
    if (res.source === "snapshot" && res.fetchedAt) {
      const d = new Date(res.fetchedAt);
      return "Reddit snapshot updated " + d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    }
    if (res.source === "snapshot-search") return "Showing matches from the cached Reddit snapshot (live search is unavailable from the browser).";
    return "";
  }

  async function loadMore(tab) {
    if (!tab.after || tab.loadingMore) return;
    const generation = authGeneration;
    const route = tab.route;
    const token = loading.get(tab.id);
    tab.loadingMore = true;
    renderTab(tab);
    try {
      const res = await loadRoute(tab.route, tab.after);
      if (generation !== authGeneration || route !== tab.route || token !== loading.get(tab.id)) return;
      const ids = new Set(tab.posts.map((p) => p.id));
      (res.posts || []).forEach((p) => { if (!ids.has(p.id)) tab.posts.push(p); });
      tab.after = res.after || null;
    } catch (e) {
      if (generation !== authGeneration || route !== tab.route || token !== loading.get(tab.id)) return;
      toast("No more pages available for this feed");
      tab.after = null;
    } finally {
      if (generation === authGeneration && route === tab.route && token === loading.get(tab.id)) tab.loadingMore = false;
      renderTab(tab);
      save();
    }
  }

  function maybeInfinite(tab, el) {
    if (tab.route.kind === "post" || !tab.after || tab.loadingMore) return;
    if (el.scrollTop + el.clientHeight > el.scrollHeight - 900) loadMore(tab);
  }

  // ---------- tab management ----------
  function switchTab(id) {
    const cur = activeTab();
    const curEl = viewEls.get(cur.id);
    if (curEl) cur.scroll = curEl.scrollTop;
    state.activeId = id;
    showActiveView();
    const tab = activeTab();
    const el = ensureView(tab);
    renderTab(tab);
    requestAnimationFrame(() => { el.scrollTop = tab.scroll || 0; });
    renderTabs();
    save();
  }

  function newTab(route, activate = true, sourceTab = null) {
    const t = defaultTab(route ? JSON.parse(JSON.stringify(route)) : feedRoute("popular"));
    if (sourceTab && state.tabs.includes(sourceTab)) {
      state.tabs.splice(state.tabs.indexOf(sourceTab) + 1, 0, t);
    } else state.tabs.push(t);
    if (activate) {
      const cur = activeTab();
      const curEl = viewEls.get(cur.id);
      if (curEl && cur.id !== t.id) cur.scroll = curEl.scrollTop;
      state.activeId = t.id;
    }
    ensureView(t);
    showActiveView();
    renderTab(t);
    renderTabs();
    save();
    loadTab(t);
    if (!activate) toast("Opened in new tab", "Switch", () => { switchTab(t.id); closeSwitcher(); });
    return t;
  }

  function duplicateTab(tab) {
    const t = defaultTab(JSON.parse(JSON.stringify(tab.route)));
    t.posts = JSON.parse(JSON.stringify(tab.posts || []));
    t.detail = tab.detail ? JSON.parse(JSON.stringify(tab.detail)) : null;
    t.after = tab.after;
    t.scroll = tab.scroll;
    t.sourceNote = tab.sourceNote;
    t.history = JSON.parse(JSON.stringify(tab.history || []));
    state.tabs.splice(state.tabs.indexOf(tab) + 1, 0, t);
    const el = ensureView(t);
    showActiveView();
    renderTab(t);
    el.scrollTop = t.scroll || 0;
    renderTabs();
    save();
    if (!t.posts.length && !t.detail) loadTab(t);
    toast("Tab duplicated");
    if (!$("#switcher").hidden) renderSwitcher();
  }

  let lastClosed = null;
  function closeTab(id) {
    const idx = state.tabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const [removed] = state.tabs.splice(idx, 1);
    lastClosed = { tab: removed, idx };
    if (!state.tabs.length) {
      const fresh = defaultTab(feedRoute("popular"));
      state.tabs.push(fresh);
      loadTab(fresh);
    }
    if (state.activeId === id) state.activeId = state.tabs[Math.min(idx, state.tabs.length - 1)].id;
    showActiveView();
    const tab = activeTab();
    const el = ensureView(tab);
    renderTab(tab);
    if (!tab.posts.length && !tab.detail && !tab.error && !tab.loading) loadTab(tab);
    requestAnimationFrame(() => { el.scrollTop = tab.scroll || 0; });
    renderTabs();
    save();
    if (!$("#switcher").hidden) renderSwitcher();
    toast("Tab closed", "Undo", () => {
      if (!lastClosed) return;
      state.tabs.splice(Math.min(lastClosed.idx, state.tabs.length), 0, lastClosed.tab);
      const restored = lastClosed.tab;
      lastClosed = null;
      state.activeId = restored.id;
      renderAll();
      if (!restored.posts.length && !restored.detail) loadTab(restored);
      if (!$("#switcher").hidden) renderSwitcher();
      save();
    });
  }

  function postRoute(p) {
    return { kind: "post", id: p.id, sub: p.subreddit, permalink: p.permalink, title: p.title };
  }

  // ---------- events inside views ----------
  viewsEl.addEventListener("click", (e) => {
    const tab = activeTab();
    const sortBtn = e.target.closest("[data-sort]");
    if (sortBtn) {
      const r = tab.route;
      navigate(tab, feedRoute(r.sub, sortBtn.dataset.sort, sortBtn.dataset.t));
      return;
    }
    const el = e.target.closest("[data-act]");
    if (!el) return;
    const act = el.dataset.act;
    const i = el.dataset.i !== undefined ? Number(el.dataset.i) : -1;
    const post = i >= 0 ? tab.posts[i] : (tab.detail ? tab.detail.post : null);
    if (act === "open") {
      e.preventDefault();
      if (!post) return;
      if (e.metaKey || e.ctrlKey) { newTab(postRoute(post), false, tab); return; }
      navigate(tab, postRoute(post));
    } else if (act === "newtab") {
      if (post) newTab(postRoute(post), false, tab);
    } else if (act === "sub") {
      if (!post) return;
      if (e.metaKey || e.ctrlKey) newTab(feedRoute(post.subreddit), false, tab);
      else navigate(tab, feedRoute(post.subreddit));
    } else if (act === "user") {
      if (!post) return;
      if (e.metaKey || e.ctrlKey) newTab({ kind: "user", user: post.author }, false, tab);
      else navigate(tab, { kind: "user", user: post.author });
    } else if (act === "dsub" && tab.detail) {
      navigate(tab, feedRoute(tab.detail.post.subreddit));
    } else if (act === "duser" && tab.detail) {
      navigate(tab, { kind: "user", user: tab.detail.post.author });
    } else if (act === "cuser") {
      const u = el.dataset.user;
      e.stopPropagation();
      if (u && u !== "[deleted]") navigate(tab, { kind: "user", user: u });
    } else if (act === "zoom") {
      if (post) openLightbox(post, Number(el.dataset.k || 0));
    } else if (act === "toggle-sort") {
      tab.sortOpen = !tab.sortOpen;
      renderTab(tab);
    } else if (act === "more") {
      loadMore(tab);
    } else if (act === "login") {
      startLogin();
    } else if (act === "retry") {
      loadTab(tab);
    } else if (act === "back") {
      if (tab.history.length) goBack(tab); else navigate(tab, feedRoute("popular"), { replace: true });
    } else if (act === "dup") {
      duplicateTab(tab);
    } else if (act === "fav" && tab.route.kind === "feed") {
      toggleFav(tab.route.sub);
      renderTab(tab);
    } else if (act === "collapse") {
      const c = el.closest(".comment");
      if (c) c.classList.toggle("collapsed");
    }
  });

  viewsEl.addEventListener("auxclick", (e) => {
    if (e.button !== 1) return;
    const card = e.target.closest(".card[data-i]");
    if (!card) return;
    e.preventDefault();
    const tab = activeTab();
    const p = tab.posts[Number(card.dataset.i)];
    if (!p) return;
    if (e.target.closest('[data-act="sub"]')) newTab(feedRoute(p.subreddit), false, tab);
    else if (e.target.closest('[data-act="user"]')) newTab({ kind: "user", user: p.author }, false, tab);
    else newTab(postRoute(p), false, tab);
  });

  let pressTimer = null, pressStart = null, longPressed = false;
  viewsEl.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse") return;
    const card = e.target.closest(".card[data-i]");
    if (!card || e.target.closest('[data-act="newtab"]')) return;
    pressStart = { x: e.clientX, y: e.clientY, card, target: e.target };
    longPressed = false;
    pressTimer = setTimeout(() => {
      longPressed = true;
      const tab = activeTab();
      const p = tab.posts[Number(card.dataset.i)];
      if (!p) return;
      if (navigator.vibrate) navigator.vibrate(15);
      const sub = pressStart.target.closest && pressStart.target.closest('[data-act="sub"]');
      if (sub) newTab(feedRoute(p.subreddit), false, tab);
      else newTab(postRoute(p), false, tab);
    }, 550);
  });
  const cancelPress = () => { clearTimeout(pressTimer); pressTimer = null; };
  viewsEl.addEventListener("pointermove", (e) => {
    if (pressStart && (Math.abs(e.clientX - pressStart.x) > 10 || Math.abs(e.clientY - pressStart.y) > 10)) cancelPress();
  });
  viewsEl.addEventListener("pointerup", cancelPress);
  viewsEl.addEventListener("pointercancel", cancelPress);
  viewsEl.addEventListener("contextmenu", (e) => { if (longPressed && e.target.closest(".card")) e.preventDefault(); });
  viewsEl.addEventListener("click", (e) => { if (longPressed) { e.preventDefault(); e.stopPropagation(); longPressed = false; } }, true);

  viewsEl.addEventListener("scroll", (e) => {
    const g = e.target;
    if (g.classList && g.classList.contains("gallery")) {
      const idx = Math.round(g.scrollLeft / g.clientWidth) + 1;
      const c = g.parentElement.querySelector(".gallery-count");
      if (c) c.textContent = `${idx} / ${g.children.length}`;
    }
  }, true);

  // ---------- switcher ----------
  function openSwitcher() {
    const cur = activeTab();
    const curEl = viewEls.get(cur.id);
    if (curEl) cur.scroll = curEl.scrollTop;
    $("#switcher").hidden = false;
    renderSwitcher();
  }
  function closeSwitcher() { $("#switcher").hidden = true; }
  function renderSwitcher() {
    $("#switcher-count").textContent = state.tabs.length;
    const grid = $("#switcher-grid");
    grid.innerHTML = "";
    state.tabs.forEach((t) => {
      const card = document.createElement("div");
      card.className = "tab-card" + (t.id === state.activeId ? " active" : "");
      const previews = t.route.kind === "post"
        ? (t.detail ? [{ title: t.detail.post.title, thumb: t.detail.post.thumb || (t.detail.post.images && t.detail.post.images[0] && t.detail.post.images[0].src) }] : [])
        : (t.posts || []).slice(0, 3);
      const count = t.route.kind === "post" ? (t.detail ? countComments(t.detail.comments) + " comments" : "") : ((t.posts || []).length ? t.posts.length + " posts" : "");
      card.innerHTML = `<div class="tab-card-head"><span class="tab-card-title"></span><button class="tab-card-close" aria-label="Close tab">×</button></div>
        <div class="tab-card-preview">${previews.map((p) => `<div class="mini">${p.thumb ? `<img loading="lazy" src="${escapeHtml(p.thumb)}" alt="">` : ""}<span></span></div>`).join("") || `<div class="mini"><span>${t.error ? "Couldn't load" : t.loading ? "Loading…" : "Empty"}</span></div>`}</div>
        <div class="tab-card-foot"><span></span><button data-dup>Duplicate</button></div>`;
      card.querySelector(".tab-card-title").textContent = routeTitle(t.route);
      card.querySelectorAll(".mini span").forEach((s, k) => { if (previews[k]) s.textContent = previews[k].title; });
      card.querySelector(".tab-card-foot span").textContent = routeKind(t.route) + (count ? " · " + count : "");
      card.querySelector(".tab-card-preview").addEventListener("click", () => { switchTab(t.id); closeSwitcher(); });
      card.querySelector(".tab-card-head").addEventListener("click", (e) => { if (!e.target.closest(".tab-card-close")) { switchTab(t.id); closeSwitcher(); } });
      card.querySelector(".tab-card-close").addEventListener("click", () => closeTab(t.id));
      card.querySelector("[data-dup]").addEventListener("click", () => duplicateTab(t));
      grid.appendChild(card);
    });
  }

  // ---------- drawer / search ----------
  function openDrawer() {
    $("#drawer").hidden = false;
    $("#scrim").hidden = false;
    renderDrawer();
  }
  function closeDrawer() { $("#drawer").hidden = true; $("#scrim").hidden = true; }
  let drawerRender = 0;
  async function renderDrawer() {
    checkExpiry();
    renderAccount();
    const renderId = ++drawerRender;
    const feeds = $("#feed-list");
    feeds.innerHTML = "";
    ["popular", "all"].forEach((s) => feeds.appendChild(chip("r/" + s, feedRoute(s))));
    const favs = $("#fav-list");
    favs.innerHTML = "";
    if (!state.favorites.length) favs.innerHTML = `<span class="muted">No favorites yet.</span>`;
    state.favorites.forEach((s) => favs.appendChild(chip("r/" + s, feedRoute(s))));
    const idx = await getIndex();
    if (renderId !== drawerRender) return;
    if (idx) {
      const cached = [...new Set((idx.feeds || []).map((f) => f.split("/")[1]))].filter((s) => s !== "popular" && s !== "all");
      cached.forEach((s) => { if (!state.favorites.map((f) => f.toLowerCase()).includes(s)) feeds.appendChild(chip("r/" + s, feedRoute(s))); });
      const d = new Date(idx.updatedAt);
      $("#data-status").textContent = "Reddit data snapshot updated " + d.toLocaleString() + ". Snapshots refresh automatically about every 30 minutes.";
    }
  }
  function chip(label, route) {
    const b = document.createElement("button");
    b.className = "chip";
    b.textContent = label;
    b.title = "Tap to open here · long-press to open in a new tab";
    let timer = null, lp = false;
    b.addEventListener("pointerdown", () => { lp = false; timer = setTimeout(() => { lp = true; newTab(route, true); closeDrawer(); }, 550); });
    b.addEventListener("pointerup", () => clearTimeout(timer));
    b.addEventListener("pointerleave", () => clearTimeout(timer));
    b.addEventListener("click", () => { if (lp) return; navigate(activeTab(), route); closeDrawer(); });
    return b;
  }
  function toggleFav(sub) {
    const i = state.favorites.findIndex((f) => f.toLowerCase() === sub.toLowerCase());
    if (i >= 0) { state.favorites.splice(i, 1); toast("Removed r/" + sub + " from favorites"); }
    else { state.favorites.push(sub); toast("Added r/" + sub + " to favorites"); }
    save();
  }

  function openSearch() {
    $("#search-sheet").hidden = false;
    const r = activeTab().route;
    const sub = r.sub;
    const row = $("#search-scope-row");
    if (sub && !["popular", "all"].includes(sub)) { row.hidden = false; $("#search-scope-label").textContent = "Search only r/" + sub; row.dataset.sub = sub; }
    else { row.hidden = true; row.dataset.sub = ""; }
    setTimeout(() => $("#search-input").focus(), 50);
  }

  // ---------- lightbox ----------
  let lb = { images: [], k: 0 };
  function openLightbox(p, k) {
    const imgs = p.images && p.images.length ? p.images : (p.thumb ? [{ src: p.thumb }] : []);
    if (!imgs.length) return;
    lb = { images: imgs, k: Math.min(k || 0, imgs.length - 1) };
    $("#lightbox").hidden = false;
    renderLb();
  }
  function renderLb() {
    $("#lb-img").src = lb.images[lb.k].src;
    $("#lb-caption").textContent = (lb.images.length > 1 ? `${lb.k + 1} / ${lb.images.length}  ` : "") + (lb.images[lb.k].caption || "");
    $("#lb-prev").hidden = lb.images.length < 2;
    $("#lb-next").hidden = lb.images.length < 2;
  }
  function lbStep(d) { lb.k = (lb.k + d + lb.images.length) % lb.images.length; renderLb(); }
  $("#lb-close").addEventListener("click", () => { $("#lightbox").hidden = true; });
  $("#lightbox").addEventListener("click", (e) => { if (e.target.id === "lightbox" || e.target.id === "lb-stage") $("#lightbox").hidden = true; });
  $("#lb-prev").addEventListener("click", () => lbStep(-1));
  $("#lb-next").addEventListener("click", () => lbStep(1));
  let lbTouchX = null;
  $("#lb-stage").addEventListener("touchstart", (e) => { lbTouchX = e.touches[0].clientX; }, { passive: true });
  $("#lb-stage").addEventListener("touchend", (e) => {
    if (lbTouchX === null) return;
    const dx = e.changedTouches[0].clientX - lbTouchX;
    if (Math.abs(dx) > 50 && lb.images.length > 1) lbStep(dx < 0 ? 1 : -1);
    lbTouchX = null;
  });

  // ---------- toast ----------
  let toastTimer = null;
  function toast(msg, actionLabel, action) {
    const t = $("#toast");
    t.innerHTML = "";
    const s = document.createElement("span");
    s.textContent = msg;
    t.appendChild(s);
    if (actionLabel) {
      const b = document.createElement("button");
      b.textContent = actionLabel;
      b.addEventListener("click", () => { t.hidden = true; action && action(); });
      t.appendChild(b);
    }
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
  }

  // ---------- chrome events ----------
  $("#btn-menu").addEventListener("click", openDrawer);
  $("#scrim").addEventListener("click", closeDrawer);
  document.querySelectorAll('[data-close="drawer"]').forEach((b) => b.addEventListener("click", closeDrawer));
  $("#btn-back").addEventListener("click", () => goBack(activeTab()));
  $("#btn-refresh").addEventListener("click", () => { cacheIndexPromise = null; loadTab(activeTab(), { restoreScroll: activeTab().scroll }); });
  $("#btn-tabs").addEventListener("click", openSwitcher);
  $("#switcher-done").addEventListener("click", closeSwitcher);
  $("#btn-new-tab").addEventListener("click", () => { newTab(feedRoute("popular"), true); closeSwitcher(); });
  $("#btn-close-others").addEventListener("click", () => {
    const cur = activeTab();
    state.tabs = [cur];
    showActiveView();
    renderTabs();
    renderSwitcher();
    save();
  });
  $("#route-title").addEventListener("click", () => { openDrawer(); setTimeout(() => $("#goto-input").focus(), 50); });
  $("#goto-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const route = parseRedditInput($("#goto-input").value);
    if (!route) return;
    $("#goto-input").value = "";
    navigate(activeTab(), route);
    closeDrawer();
  });
  $("#btn-search").addEventListener("click", openSearch);
  $("#search-cancel").addEventListener("click", () => { $("#search-sheet").hidden = true; });
  $("#search-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = $("#search-input").value.trim();
    if (!q) return;
    const row = $("#search-scope-row");
    const sub = !row.hidden && $("#search-scope").checked ? row.dataset.sub : "";
    $("#search-sheet").hidden = true;
    navigate(activeTab(), { kind: "search", q, sub });
  });
  $("#theme-seg").addEventListener("click", (e) => {
    const b = e.target.closest("[data-theme-choice]");
    if (!b) return;
    state.theme = b.dataset.themeChoice;
    applyPrefs();
    save();
  });
  $("#layout-seg").addEventListener("click", (e) => {
    const b = e.target.closest("[data-layout]");
    if (!b) return;
    state.layout = b.dataset.layout;
    applyPrefs();
    state.tabs.forEach((t) => { if (t.route.kind !== "post") renderTab(t); });
    save();
  });
  $("#btn-reset").addEventListener("click", () => {
    localStorage.removeItem(STORE_KEY);
    location.reload();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!$("#lightbox").hidden) $("#lightbox").hidden = true;
      else if (!$("#switcher").hidden) closeSwitcher();
      else if (!$("#search-sheet").hidden) $("#search-sheet").hidden = true;
      else closeDrawer();
    }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "t") { e.preventDefault(); newTab(feedRoute("popular"), true); }
  });
  window.addEventListener("pagehide", () => {
    const cur = activeTab();
    const el = viewEls.get(cur.id);
    if (el) cur.scroll = el.scrollTop;
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
  });

  function normalizeSubreddit(input) {
    let s = String(input || "").trim();
    const link = s.match(/^(?:https?:\/\/)?(?:www\.|old\.|new\.|m\.|np\.)?reddit\.com\/r\/([^/?#]+)(?:[/?#].*)?$/i);
    if (link) s = link[1];
    else {
      s = s.replace(/^\/+/, "");
      s = s.replace(/^r\//i, "");
      s = s.replace(/\/+$/, "");
    }
    return /^[A-Za-z0-9_]{2,21}$/.test(s) ? s : null;
  }

  $("#add-sub-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = $("#add-sub-input");
    const error = $("#add-sub-error");
    const sub = normalizeSubreddit(input.value);
    if (!sub) {
      error.textContent = "Enter a subreddit name, such as science or r/science. Use 2–21 letters, numbers, or underscores.";
      error.hidden = false;
      input.setAttribute("aria-invalid", "true");
      input.focus();
      return;
    }
    error.hidden = true;
    input.removeAttribute("aria-invalid");
    const existing = state.favorites.find((f) => f.toLowerCase() === sub.toLowerCase());
    const name = existing || sub;
    if (!existing) state.favorites.push(name);
    input.value = "";
    closeDrawer();
    newTab(feedRoute(name), true);
    flushState();
    toast(existing ? "r/" + name + " is already in Favorites" : "Added r/" + name + " to Favorites");
  });
  $("#add-sub-input").addEventListener("input", () => {
    $("#add-sub-error").hidden = true;
    $("#add-sub-input").removeAttribute("aria-invalid");
  });

  document.addEventListener("visibilitychange", () => { if (!document.hidden) checkExpiry(); });
  window.addEventListener("pageshow", checkExpiry);
  window.addEventListener("focus", checkExpiry);
  window.addEventListener("storage", (e) => {
    if (e.key !== AUTH_KEY && e.key !== null) return;
    const next = readStoredAuth();
    const before = auth && auth.accessToken;
    const after = next && next.accessToken;
    if (before === after) {
      if (next && auth && next.username !== auth.username) { auth.username = next.username; renderAccount(); }
      return;
    }
    auth = next && next.expiresAt > Date.now() ? next : null;
    authGeneration++;
    subscriptions = [];
    subscriptionsStatus = "";
    authMessage = "";
    scheduleExpiry();
    resetViewsForAuth();
    if (isSignedIn()) loadAccount();
  });
  window.addEventListener("hashchange", () => {
    if (!consumeOAuthCallback()) return;
    scheduleExpiry();
    resetViewsForAuth();
    if (isSignedIn() && !auth.username) loadAccount();
    if (authMessage) openDrawer();
  });

  // ---------- boot ----------
  const returnedFromLogin = consumeOAuthCallback();
  if (returnedFromLogin || state.authData !== !!isSignedIn() || (!isSignedIn() && auth)) {
    if (returnedFromLogin || state.authData) clearTabContent();
  }
  if (auth && !isSignedIn()) {
    auth = null;
    authMessage = authMessage || "Your Reddit session expired. Log in again to load live Reddit.";
  }
  if (!auth) storageRemove(AUTH_KEY);
  state.authData = isSignedIn();
  if (!isSignedIn()) {
    if (state.tabs.some((t) => t.privateData)) clearTabContent();
  }
  applyPrefs();
  accountBooted = true;
  renderAccount();
  scheduleExpiry();
  renderAll();
  state.tabs.forEach((t) => {
    loadTab(t, { restoreScroll: t.scroll || 0 });
  });

  if (isSignedIn()) loadAccount();
  if (authMessage) openDrawer();

  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    window.addEventListener("load", () => navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).catch(() => {}));
  }

  window.__multitab = { get state() { return state; }, loadRoute };
})();
