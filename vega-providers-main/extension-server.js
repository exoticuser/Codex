const http = require("http");
const path = require("path");
const fs = require("fs");
const { execSync } = require("child_process");

const port = process.env.PORT || 3002;
const distDir = path.join(__dirname, "dist");
const publicDir = path.join(__dirname, "public");

const cache = new Map();
const cacheTtlMs = 5 * 60 * 1000;

const providerContextPath = path.join(distDir, "providerContext.js");

const buildIfNeeded = () => {
  if (!fs.existsSync(distDir)) {
    execSync("node build-simple.js", { stdio: "inherit" });
    return;
  }

  if (!fs.existsSync(providerContextPath)) {
    execSync("node build-simple.js", { stdio: "inherit" });
  }
};

const getProviderContext = () => {
  delete require.cache[require.resolve(providerContextPath)];
  return require(providerContextPath).providerContext;
};

const getManifest = () => {
  const manifestPath = path.join(__dirname, "manifest.json");
  return JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
};

const getProviderModule = (providerName, moduleName) => {
  const modulePath = path.join(distDir, providerName, `${moduleName}.js`);
  if (!fs.existsSync(modulePath)) {
    return null;
  }
  delete require.cache[require.resolve(modulePath)];
  return require(modulePath);
};

const getCacheKey = (keyParts) => JSON.stringify(keyParts);

const getCachedValue = (key) => {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  return entry.value;
};

const setCachedValue = (key, value, ttlMs = cacheTtlMs) => {
  cache.set(key, { value, expiresAt: Date.now() + ttlMs });
};

const readJsonBody = (req) =>
  new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 1e6) {
        req.destroy();
        reject(new Error("Payload too large"));
      }
    });
    req.on("end", () => {
      if (!data) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(data));
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });

const sendJson = (res, statusCode, payload) => {
  res.writeHead(statusCode, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
};

const sendFile = (res, filePath) => {
  const fileStream = fs.createReadStream(filePath);
  fileStream.on("error", () => {
    res.writeHead(404);
    res.end("Not found");
  });
  res.writeHead(200, { "Content-Type": getContentType(filePath) });
  fileStream.pipe(res);
};

const getContentType = (filePath) => {
  if (filePath.endsWith(".html")) return "text/html";
  if (filePath.endsWith(".css")) return "text/css";
  if (filePath.endsWith(".js")) return "application/javascript";
  if (filePath.endsWith(".png")) return "image/png";
  if (filePath.endsWith(".jpg") || filePath.endsWith(".jpeg"))
    return "image/jpeg";
  return "application/octet-stream";
};

const serveStatic = (req, res, pathname) => {
  const safePath = path.normalize(path.join(publicDir, pathname));
  if (!safePath.startsWith(publicDir)) {
    res.writeHead(400);
    res.end("Invalid path");
    return;
  }
  if (fs.existsSync(safePath) && fs.statSync(safePath).isFile()) {
    sendFile(res, safePath);
    return;
  }
  res.writeHead(404);
  res.end("Not found");
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === "GET" && url.pathname === "/") {
    sendFile(res, path.join(publicDir, "index.html"));
    return;
  }

  if (req.method === "GET" && !url.pathname.startsWith("/api/")) {
    serveStatic(req, res, url.pathname);
    return;
  }

  if (!url.pathname.startsWith("/api/")) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }

  try {
    if (req.method === "GET" && url.pathname === "/api/providers") {
      buildIfNeeded();
      const manifest = getManifest();
      const providers = manifest.filter((provider) => !provider.disabled);
      sendJson(res, 200, providers);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/cache") {
      sendJson(res, 200, { size: cache.size, ttlMs: cacheTtlMs });
      return;
    }

    if (req.method === "DELETE" && url.pathname === "/api/cache") {
      cache.clear();
      sendJson(res, 200, { cleared: true });
      return;
    }

    const providerMatch = url.pathname.match(
      /^\/api\/provider\/([^/]+)\/(catalog|posts|search|meta|episodes|stream)$/
    );

    if (!providerMatch || req.method !== "POST") {
      sendJson(res, 404, { error: "Not found" });
      return;
    }

    const providerName = providerMatch[1];
    const action = providerMatch[2];
    buildIfNeeded();
    const body = await readJsonBody(req);

    if (action === "catalog") {
      const cacheKey = getCacheKey(["catalog", providerName]);
      const cached = getCachedValue(cacheKey);
      if (cached) {
        sendJson(res, 200, cached);
        return;
      }
      const catalogModule = getProviderModule(providerName, "catalog");
      if (!catalogModule) {
        sendJson(res, 404, { error: "Catalog module not found" });
        return;
      }
      const payload = {
        catalog: catalogModule.catalog || [],
        genres: catalogModule.genres || [],
      };
      setCachedValue(cacheKey, payload);
      sendJson(res, 200, payload);
      return;
    }

    if (action === "posts") {
      const { filter = "", page = 1 } = body || {};
      const cacheKey = getCacheKey(["posts", providerName, filter, page]);
      const cached = getCachedValue(cacheKey);
      if (cached) {
        sendJson(res, 200, cached);
        return;
      }
      const postsModule = getProviderModule(providerName, "posts");
      if (!postsModule || !postsModule.getPosts) {
        sendJson(res, 404, { error: "Posts module not found" });
        return;
      }
      const providerContext = getProviderContext();
      const posts = await postsModule.getPosts({
        filter,
        page,
        providerValue: providerName,
        signal: new AbortController().signal,
        providerContext,
      });
      setCachedValue(cacheKey, posts);
      sendJson(res, 200, posts);
      return;
    }

    if (action === "search") {
      const { searchQuery = "", page = 1 } = body || {};
      const cacheKey = getCacheKey(["search", providerName, searchQuery, page]);
      const cached = getCachedValue(cacheKey);
      if (cached) {
        sendJson(res, 200, cached);
        return;
      }
      const postsModule = getProviderModule(providerName, "posts");
      if (!postsModule || !postsModule.getSearchPosts) {
        sendJson(res, 404, { error: "Search not supported by provider" });
        return;
      }
      const providerContext = getProviderContext();
      const posts = await postsModule.getSearchPosts({
        searchQuery,
        page,
        providerValue: providerName,
        signal: new AbortController().signal,
        providerContext,
      });
      setCachedValue(cacheKey, posts);
      sendJson(res, 200, posts);
      return;
    }

    if (action === "meta") {
      const { link } = body || {};
      const cacheKey = getCacheKey(["meta", providerName, link]);
      const cached = getCachedValue(cacheKey);
      if (cached) {
        sendJson(res, 200, cached);
        return;
      }
      const metaModule = getProviderModule(providerName, "meta");
      if (!metaModule || !metaModule.getMeta) {
        sendJson(res, 404, { error: "Meta module not found" });
        return;
      }
      const providerContext = getProviderContext();
      const meta = await metaModule.getMeta({ link, providerContext });
      setCachedValue(cacheKey, meta);
      sendJson(res, 200, meta);
      return;
    }

    if (action === "episodes") {
      const { url } = body || {};
      const cacheKey = getCacheKey(["episodes", providerName, url]);
      const cached = getCachedValue(cacheKey);
      if (cached) {
        sendJson(res, 200, cached);
        return;
      }
      const episodesModule = getProviderModule(providerName, "episodes");
      if (!episodesModule || !episodesModule.getEpisodes) {
        sendJson(res, 404, { error: "Episodes module not found" });
        return;
      }
      const providerContext = getProviderContext();
      const episodes = await episodesModule.getEpisodes({
        url,
        providerContext,
      });
      setCachedValue(cacheKey, episodes);
      sendJson(res, 200, episodes);
      return;
    }

    if (action === "stream") {
      const { link, type = "movie" } = body || {};
      const cacheKey = getCacheKey(["stream", providerName, link, type]);
      const cached = getCachedValue(cacheKey);
      if (cached) {
        sendJson(res, 200, cached);
        return;
      }
      const streamModule = getProviderModule(providerName, "stream");
      if (!streamModule || !streamModule.getStream) {
        sendJson(res, 404, { error: "Stream module not found" });
        return;
      }
      const providerContext = getProviderContext();
      const streams = await streamModule.getStream({
        link,
        type,
        signal: new AbortController().signal,
        providerContext,
      });
      setCachedValue(cacheKey, streams);
      sendJson(res, 200, streams);
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (error) {
    sendJson(res, 500, { error: error.message });
  }
});

server.listen(port, () => {
  console.log(`Extension web app running at http://localhost:${port}`);
});
