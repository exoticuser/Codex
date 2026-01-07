const providerSelect = document.getElementById("providerSelect");
const filterSelect = document.getElementById("filterSelect");
const pageInput = document.getElementById("pageInput");
const postsList = document.getElementById("postsList");
const metaPanel = document.getElementById("metaPanel");
const streamList = document.getElementById("streamList");
const searchInput = document.getElementById("searchInput");
const cacheStatus = document.getElementById("cacheStatus");
const playerWrapper = document.getElementById("playerWrapper");

const refreshProvidersButton = document.getElementById("refreshProviders");
const clearCacheButton = document.getElementById("clearCache");
const loadPostsButton = document.getElementById("loadPosts");
const searchPostsButton = document.getElementById("searchPosts");

let currentProvider = null;
let currentCatalog = [];
let currentGenres = [];
let activePlayer = null;

const apiRequest = async (url, options = {}) => {
  const response = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });

  if (!response.ok) {
    const message = await response.json().catch(() => ({ error: "Error" }));
    throw new Error(message.error || "Request failed");
  }

  return response.json();
};

const updateCacheStatus = async () => {
  try {
    const data = await apiRequest("/api/cache");
    cacheStatus.textContent = `Cache: ${data.size} entries · TTL ${Math.round(
      data.ttlMs / 60000
    )}m`;
  } catch (error) {
    cacheStatus.textContent = "Cache: unavailable";
  }
};

const renderProviders = (providers) => {
  providerSelect.innerHTML = "";
  providers.forEach((provider) => {
    const option = document.createElement("option");
    option.value = provider.value;
    option.textContent = `${provider.display_name} (${provider.type})`;
    providerSelect.appendChild(option);
  });
  currentProvider = providerSelect.value;
};

const renderFilters = () => {
  filterSelect.innerHTML = "";
  const combined = [...currentCatalog, ...currentGenres];
  combined.forEach((filterItem) => {
    const option = document.createElement("option");
    option.value = filterItem.filter;
    option.textContent = filterItem.title;
    filterSelect.appendChild(option);
  });
};

const renderPosts = (posts) => {
  postsList.innerHTML = "";

  if (!posts.length) {
    postsList.innerHTML = "<div class=\"empty\">No posts returned.</div>";
    return;
  }

  posts.forEach((post) => {
    const item = document.createElement("div");
    item.className = "list-item";
    item.innerHTML = `
      <img src="${post.image}" alt="${post.title}" />
      <div>
        <h4>${post.title}</h4>
        <p>${post.link}</p>
      </div>
    `;
    item.addEventListener("click", () => loadMeta(post));
    postsList.appendChild(item);
  });
};

const renderMeta = (meta) => {
  metaPanel.innerHTML = "";
  streamList.innerHTML = "";
  playerWrapper.innerHTML = "<div class=\"empty\">Select a stream to start playback.</div>";

  const header = document.createElement("div");
  header.className = "meta-header";
  header.innerHTML = `
    <img src="${meta.image}" alt="${meta.title}" />
    <div>
      <h3>${meta.title}</h3>
      <p>${meta.synopsis || "No synopsis available."}</p>
      <div class="meta-tags"></div>
    </div>
  `;

  const tags = header.querySelector(".meta-tags");
  (meta.tags || []).forEach((tag) => {
    const tagEl = document.createElement("span");
    tagEl.className = "tag";
    tagEl.textContent = tag;
    tags.appendChild(tagEl);
  });

  metaPanel.appendChild(header);

  const linkGroups = document.createElement("div");
  linkGroups.className = "link-group";

  meta.linkList.forEach((link) => {
    const button = document.createElement("button");
    button.className = "link-button";
    button.innerHTML = `<strong>${link.title}</strong><span>${
      link.quality || ""
    }</span>`;

    button.addEventListener("click", async () => {
      if (link.episodesLink) {
        const episodes = await apiRequest(
          `/api/provider/${currentProvider}/episodes`,
          {
            method: "POST",
            body: JSON.stringify({ url: link.episodesLink }),
          }
        );
        const firstEpisode = episodes[0];
        if (firstEpisode) {
          await loadStreams(firstEpisode.link, "series");
        }
      } else if (link.directLinks && link.directLinks.length) {
        await loadStreams(link.directLinks[0].link, link.directLinks[0].type);
      }
    });

    linkGroups.appendChild(button);
  });

  metaPanel.appendChild(linkGroups);
};

const renderStreams = (streams) => {
  streamList.innerHTML = "";

  if (!streams.length) {
    streamList.innerHTML = "<div class=\"empty\">No streams available.</div>";
    return;
  }

  streams.forEach((stream, index) => {
    const item = document.createElement("div");
    item.className = "stream-item";
    item.innerHTML = `
      <div class="stream-header">
        <strong>${stream.server}</strong>
        <span>${stream.quality || "Auto"} · ${stream.type}</span>
      </div>
      <div class="stream-actions">
        <button class="ghost">Play</button>
        <a href="${stream.link}" target="_blank" rel="noreferrer">Open Link</a>
      </div>
    `;
    item.querySelector("button").addEventListener("click", () => {
      loadPlayer(stream, index);
    });
    streamList.appendChild(item);
  });

  loadPlayer(streams[0], 0);
};

const loadPlayer = (stream, index) => {
  if (!window.Playerjs) {
    playerWrapper.innerHTML =
      "<div class=\"empty\">Player.js is unavailable.</div>";
    return;
  }

  playerWrapper.innerHTML = "<div id=\"player\"></div>";
  activePlayer = new window.Playerjs({
    id: "player",
    file: stream.link,
    title: stream.server || `Stream ${index + 1}`,
  });
};

const loadProviders = async () => {
  const providers = await apiRequest("/api/providers");
  renderProviders(providers);
  await loadCatalog();
  await updateCacheStatus();
};

const loadCatalog = async () => {
  if (!currentProvider) return;
  const data = await apiRequest(`/api/provider/${currentProvider}/catalog`, {
    method: "POST",
  });
  currentCatalog = data.catalog || [];
  currentGenres = data.genres || [];
  renderFilters();
};

const loadPosts = async () => {
  if (!currentProvider) return;
  const filter = filterSelect.value;
  const page = Number(pageInput.value) || 1;
  const posts = await apiRequest(`/api/provider/${currentProvider}/posts`, {
    method: "POST",
    body: JSON.stringify({ filter, page }),
  });
  renderPosts(posts);
  await updateCacheStatus();
};

const loadMeta = async (post) => {
  if (!currentProvider) return;
  const meta = await apiRequest(`/api/provider/${currentProvider}/meta`, {
    method: "POST",
    body: JSON.stringify({ link: post.link }),
  });
  renderMeta(meta);
  await updateCacheStatus();
};

const loadStreams = async (link, type = "movie") => {
  if (!currentProvider) return;
  const streams = await apiRequest(`/api/provider/${currentProvider}/stream`, {
    method: "POST",
    body: JSON.stringify({ link, type }),
  });
  renderStreams(streams);
  await updateCacheStatus();
};

const searchPosts = async () => {
  if (!currentProvider) return;
  const searchQuery = searchInput.value.trim();
  if (!searchQuery) return;

  const posts = await apiRequest(`/api/provider/${currentProvider}/search`, {
    method: "POST",
    body: JSON.stringify({ searchQuery, page: 1 }),
  });
  renderPosts(posts);
  await updateCacheStatus();
};

providerSelect.addEventListener("change", async () => {
  currentProvider = providerSelect.value;
  await loadCatalog();
});

refreshProvidersButton.addEventListener("click", loadProviders);
clearCacheButton.addEventListener("click", async () => {
  await apiRequest("/api/cache", { method: "DELETE" });
  await updateCacheStatus();
});
loadPostsButton.addEventListener("click", loadPosts);
searchPostsButton.addEventListener("click", searchPosts);

loadProviders().catch((error) => {
  postsList.innerHTML = `<div class=\"empty\">${error.message}</div>`;
});
