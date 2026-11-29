/*
 * CollabU application shell.
 * ---------------------------------------------------------------------------
 * This file replaces the original LocalStorage prototype. `state` is now a
 * read-through cache hydrated from Supabase; every mutation calls window.API,
 * updates the cache, and re-renders. Realtime changes trigger a debounced
 * refresh. Inline onclick handlers keep working because all functions are
 * declared in the global scope of this classic script.
 */

/* ------------------------------------------------------------------ state */

const VALID_VIEWS = ["home", "explore", "teammates", "connections", "workspaces", "hackathons", "challenges", "dashboard", "skill-swap", "demo-feed", "incubator", "cofounder", "kudos"];

const state = {
  currentView: "home",
  activeWorkspaceId: null,
  activeWorkspaceTab: "chat",
  activeHackathonTab: "events",
  user: null,
  projects: [],
  students: [],
  events: [],
  communities: [],
  savedIds: [],
  applications: [],
  blockedIds: [],
  notifications: [],
  connections: [],
  blockedUsers: [],
  challenge: { loading: false, loaded: false, connection: null, team: null, members: [], days: [], events: [] },
  _renderedWsId: null,
  _knownMyProjectIds: new Set(),
  _initialized: false
};

let _refreshTimer = null;

/* ---------------------------------------------------------------- helpers */

function escapeHtml(str) {
  return String(str || "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}

function showToast(msg) {
  const el = document.getElementById("toast");
  const msgEl = document.getElementById("toastMsg");
  if (!el || !msgEl) return;
  msgEl.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => el.classList.add("hidden"), 3400);
}

function toastError(err) {
  console.error("[CollabU]", err);
  const msg = (err && (err.message || err.error_description)) || "Please try again.";
  showToast("Something went wrong: " + msg);
}

function computeMatchScore(skillsList) {
  if (!state.user) return 72;
  const userSkills = (state.user.skills || []).map((s) => s.toLowerCase().trim());
  if (!skillsList || !skillsList.length) return 72;
  let hits = 0;
  skillsList.forEach((sk) => {
    const low = sk.toLowerCase();
    if (userSkills.some((u) => low.includes(u) || u.includes(low))) hits++;
  });
  return Math.min(98, Math.round(62 + (hits / skillsList.length) * 36));
}

/* --------------------------------------------------------------- shapers */

function shapeUser(p) {
  return {
    id: p.id,
    name: p.name || "Student",
    initials: p.initials || API.initialsOf(p.name),
    college: p.college || "CGC University (CGCU)",
    department: p.department || "",
    semester: p.semester || "",
    role: p.role || "Student",
    availability: p.availability || "Open to Collaborate",
    workStyle: p.work_style || "",
    workHours: p.work_hours || "",
    leadership: p.leadership_style || "",
    skills: p.skills || [],
    interests: p.interests || [],
    bio: p.bio || "",
    achievements: p.achievements || "",
    avatarUrl: p.avatar_url || "",
    verified: !!p.verified,
    allowCrossCollege: p.allow_cross_college !== false,
    showEduPublic: p.show_edu_public !== false
  };
}

function shapeStudent(p, projects) {
  const owned = (projects || []).filter(
    (pr) => pr.creatorId === p.id || (pr.memberIds || []).includes(p.id)
  ).length;
  const showEdu = p.show_edu_public !== false;
  return {
    id: p.id,
    name: p.name || "Student",
    initials: p.initials || API.initialsOf(p.name),
    college: showEdu ? p.college || "" : "Hidden",
    dept: showEdu ? p.department || "" : "",
    sem: showEdu ? p.semester || "" : "",
role: p.role || "Student",
    availability: p.availability || "Open to Collaborate",
    workStyle: p.work_style || "",
    workHours: p.work_hours || "",
    leadership: p.leadership_style || "",
    verified: !!p.verified,
    skills: p.skills || [],
    interests: p.interests || [],
    achievements: p.achievements || "",
    bio: p.bio || "",
    projectsCount: owned
  };
}

function myProjects() {
  if (!state.user) return [];
  return state.projects.filter(
    (p) => p.creatorId === state.user.id || (p.memberIds || []).includes(state.user.id)
  );
}

/* ------------------------------------------------------------ data access */

async function loadData() {
  const user = Auth.getUser();
  if (!user) throw new Error("Not authenticated");

const profiles = await API.listProfiles();
  const [profile, projects, savedIds, apps, notifs, blocked, events, communities, conns, opportunities, officeHours, officeHourBookings] = await Promise.all([
    API.ensureProfile(user.id, user.email),
    API.listProjects(profiles),
    API.listSavedIds(user.id),
    API.listMyApplications(user.id),
    API.listNotifications(user.id),
    API.listBlockedIds(user.id),
    API.listEvents(user.id),
    API.listCommunities(user.id),
    API.listConnections(user.id),
    API.listOpportunities(),
    API.listOfficeHours(),
    API.listOfficeHourBookings(user.id)
  ]);

  const myIds = projects
    .filter((p) => p.creatorId === user.id || p.memberIds.includes(user.id))
    .map((p) => p.id);
  const newMine = state._initialized
    ? myIds.filter((id) => !state._knownMyProjectIds.has(id))
    : [];

  state.user = shapeUser(profile || { id: user.id, name: user.email || "Student" });
  state.projects = projects;
  state.students = profiles
    .filter((p) => p.id !== user.id && !blocked.includes(p.id))
    .map((p) => shapeStudent(p, projects));
  state.savedIds = savedIds;
  state.applications = apps;
  state.notifications = notifs;
  state.blockedIds = blocked;
  state.events = events;
  state.communities = communities;
  state.connections = conns;
  state.opportunities = opportunities || [];
  state.officeHours = officeHours || [];
  state.officeHourBookings = officeHourBookings || [];
  state.blockedUsers = await API.listBlockedUsers(user.id);

  state._knownMyProjectIds = new Set(myIds);
  state._initialized = true;

  const mine = myProjects();
  if (!mine.some((p) => p.id === state.activeWorkspaceId)) {
    state.activeWorkspaceId = mine.length ? mine[0].id : (state.projects[0] ? state.projects[0].id : null);
  }

  if (newMine.length) {
    newMine.slice(0, 2).forEach((id) => {
      const p = projects.find((x) => x.id === id);
      if (p) showToast("You were added to " + p.title);
    });
  }
}

async function refreshAll() {
  await loadData();
  renderCurrentView();
}

function scheduleRefresh() {
  clearTimeout(_refreshTimer);
  _refreshTimer = setTimeout(() => {
    refreshAll().catch((err) => console.error("[CollabU] refresh failed", err));
  }, 300);
}

/* --------------------------------------------------------------- routing */

function parseHash() {
  const raw = (window.location.hash || "").replace(/^#\/?/, "").trim();
  return VALID_VIEWS.includes(raw) ? raw : "dashboard";
}

function applyView(view) {
  document.querySelectorAll(".view-section").forEach((s) => s.classList.add("hidden"));
  const target = document.getElementById("view-" + view);
  if (target) target.classList.remove("hidden");

  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.classList.toggle("nav-link-active", btn.dataset.nav === view);
  });

  if (typeof window.scrollTo === "function") {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
}

function navigateTo(view, skipHash) {
  if (!Auth.isAuthenticated()) {
    Auth.show();
    return;
  }
  if (!VALID_VIEWS.includes(view)) view = "dashboard";

  state.currentView = view;
  applyView(view);

  if (!skipHash && window.location.hash !== "#" + view) {
    history.pushState(null, "", "#" + view);
  }
  renderCurrentView();
}

function filterByDomain(domain) {
  navigateTo("explore");
  const sel = document.getElementById("exploreCategory");
  if (sel) {
    sel.value = domain;
    renderMarketplace();
  }
}

function toggleMobileMenu() {
  const menu = document.getElementById("mobileMenu");
  if (menu) menu.classList.toggle("hidden");
}

function toggleMoreMenu() {
  const menu = document.getElementById("moreMenu");
  if (menu) menu.classList.toggle("hidden");
}

/* --------------------------------------------------------------- loader */

function ensureLoader() {
  if (document.getElementById("appLoader")) return;
  document.body.insertAdjacentHTML(
    "beforeend",
    `<div id="appLoader" class="hidden fixed inset-0 z-[90] bg-canvas/80 backdrop-blur-sm flex items-center justify-center">
       <div class="flex flex-col items-center gap-3">
         <div class="w-10 h-10 rounded-full border-4 border-gray-200 border-t-charcoal animate-spin"></div>
         <div class="text-xs font-bold text-charcoal">Loading your workspace…</div>
       </div>
     </div>`
  );
}

function showLoader(show) {
  const el = document.getElementById("appLoader");
  if (el) el.classList.toggle("hidden", !show);
}

/* ------------------------------------------------------------ notifications */

function renderNotifications() {
  const badge = document.getElementById("notifBadge");
  const unread = state.notifications.filter((n) => !n.read).length;
  if (badge) {
    if (unread > 0) {
      badge.textContent = unread > 9 ? "9+" : String(unread);
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }
  }

  const list = document.getElementById("notifList");
  const dash = document.getElementById("dashNotifList");

  if (list) {
    list.innerHTML = state.notifications.length
      ? state.notifications
          .map(
            (n) => `
        <div class="px-4 py-3 text-xs ${n.read ? "bg-white" : "bg-limeu-soft/40"}">
          <div class="font-medium text-charcoal">${escapeHtml(n.text)}</div>
          <div class="text-[11px] text-muted mt-1">${escapeHtml(n.time)}</div>
        </div>`
          )
          .join("")
      : '<div class="p-4 text-xs text-muted text-center">No notifications yet.</div>';
  }

  if (dash) {
    dash.innerHTML = state.notifications.length
      ? state.notifications
          .map(
            (n) => `
        <div class="p-3 rounded-xl text-xs ${n.read ? "bg-canvas border border-gray-200" : "bg-limeu-soft/50 border border-limeu/30"}">
          <div class="font-medium text-charcoal">${escapeHtml(n.text)}</div>
          <div class="text-[11px] text-muted mt-0.5">${escapeHtml(n.time)}</div>
        </div>`
          )
          .join("")
      : '<div class="text-xs text-muted py-4 text-center">No notifications yet.</div>';
  }
}

function toggleNotifications() {
  const dd = document.getElementById("notifDropdown");
  if (dd) dd.classList.toggle("hidden");
}

async function markAllNotificationsRead() {
  try {
    await API.markAllNotificationsRead(state.user.id);
    state.notifications.forEach((n) => (n.read = true));
    renderNotifications();
  } catch (err) {
    toastError(err);
  }
}

/* --------------------------------------------------------------- renderers */

function getCollegeCounts() {
  const map = {};
  const add = (raw) => {
    const name = String(raw || "").trim();
    if (!name || name.toLowerCase() === "hidden") return;
    const key = name.toLowerCase();
    if (!map[key]) map[key] = { name, count: 0 };
    map[key].count += 1;
  };
  if (state.user && state.user.college) add(state.user.college);
  state.students.forEach((s) => add(s.college));
  const result = {};
  Object.values(map).forEach((v) => {
    result[v.name] = (result[v.name] || 0) + v.count;
  });
  return result;
}

function renderHomeStats() {
  const ideas = state.projects.length;
  const builders = state.students.length + (state.user ? 1 : 0);
  const colleges = getCollegeCounts();
  const collegeCount = Object.keys(colleges).length;

  const setText = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = Number(value).toLocaleString();
  };
  setText("statIdeas", ideas);
  setText("statColleges", collegeCount);
  setText("statBuilders", builders);

  const strip = document.getElementById("collegeStrip");
  if (!strip) return;

  const entries = Object.entries(colleges)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5);

  if (!entries.length) {
    strip.innerHTML = '<span class="text-muted">Your campus could be next.</span>';
    return;
  }

  strip.innerHTML = entries
    .map(
      ([name, count]) =>
        `<span class="flex items-center gap-1.5"><span class="w-5 h-5 rounded bg-gray-200/80 inline-flex items-center justify-center text-[10px]">${icon("building", "w-3 h-3")}</span> ${escapeHtml(name)}${count > 1 ? ` <span class="text-limeu-dark">(${count})</span>` : ""}</span>`
    )
    .join("");
}

function renderHome() {
  renderHomeStats();

  const featured = state.projects.filter((p) => p.featured).slice(0, 3);
  const grid = document.getElementById("homeFeaturedGrid");
  if (!grid) return;

  if (!featured.length) {
    grid.innerHTML =
      '<div class="col-span-full bg-white rounded-2xl border border-gray-200 p-10 text-center text-sm text-muted">No featured projects yet. Post the first idea!</div>';
    return;
  }

  grid.innerHTML = featured
    .map(
      (p) => `
      <div onclick="openProjectModal('${p.id}')" class="cursor-pointer bg-white rounded-2xl border border-gray-200/90 overflow-hidden shadow-sm hover:shadow-lg hover:border-limeu transition-all flex flex-col group">
        <div class="relative h-48 bg-canvas overflow-hidden">
          <span class="absolute top-3 left-3 z-10 px-2.5 py-1 rounded-lg bg-white/90 backdrop-blur text-xs font-extrabold text-charcoal shadow-sm">${escapeHtml(p.num)}</span>
          ${p.image ? `<img src="${p.image}" alt="${escapeHtml(p.title)}" class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" />` : `<div class="w-full h-full flex items-center justify-center bg-limeu-soft text-limeu-dark font-black text-lg">${escapeHtml(p.category)}</div>`}
        </div>
        <div class="p-5 flex-1 flex flex-col justify-between space-y-3">
          <div>
            <h3 class="font-extrabold text-lg text-charcoal">${escapeHtml(p.title)}</h3>
            <p class="text-xs text-muted mt-0.5">${escapeHtml(p.tagline)}</p>
            <div class="flex flex-wrap gap-1.5 mt-3">
              ${p.skills.slice(0, 3).map((s) => `<span class="px-2.5 py-0.5 rounded-full bg-canvas border border-gray-200 text-[11px] font-semibold text-charcoal">${escapeHtml(s)}</span>`).join("")}
            </div>
          </div>
          <div class="pt-3 border-t border-gray-100 text-[11px] text-muted">
            <span class="font-bold text-charcoal">Needed:</span> ${p.neededRoles.map((r) => escapeHtml(r)).join(", ")}
          </div>
        </div>
      </div>`
    )
    .join("");
}

function renderMarketplace() {
  const q = (document.getElementById("exploreSearch") || {}).value || "";
  const cat = (document.getElementById("exploreCategory") || {}).value || "All";
  const type = (document.getElementById("exploreType") || {}).value || "All";
  const sort = (document.getElementById("exploreSort") || {}).value || "match";
  const crossOnly = !!(document.getElementById("exploreCrossCollege") || {}).checked;
  const savedOnly = !!(document.getElementById("exploreSavedOnly") || {}).checked;
  const needle = q.toLowerCase();

  let list = state.projects.map((p) => Object.assign({}, p, { match: computeMatchScore(p.skills) }));

  list = list.filter((p) => {
    if (cat !== "All" && p.category !== cat) return false;
    if (type !== "All" && p.type !== type) return false;
    if (crossOnly && !p.crossCollege) return false;
    if (savedOnly && !state.savedIds.includes(p.id)) return false;
    if (needle) {
      const hay = [p.title, p.tagline, p.description, p.college, ...p.skills, ...p.neededRoles]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });

  if (sort === "match") list.sort((a, b) => b.match - a.match);
  else if (sort === "openings") list.sort((a, b) => (b.teamSize - b.members.length) - (a.teamSize - a.members.length));
  // "newest" keeps the API order (created_at desc)

  const count = document.getElementById("exploreCount");
  if (count) count.textContent = "Showing " + list.length + " project" + (list.length === 1 ? "" : "s");

  const grid = document.getElementById("marketplaceGrid");
  if (!grid) return;

  if (!list.length) {
    grid.innerHTML =
      '<div class="col-span-full bg-white rounded-2xl border border-gray-200 p-10 text-center text-sm text-muted">No matching projects found. Try broadening your filters or post your own idea!</div>';
    return;
  }

  grid.innerHTML = list
    .map((p) => {
      const isSaved = state.savedIds.includes(p.id);
      return `
      <div class="bg-white rounded-2xl border border-gray-200 p-5 shadow-sm hover:shadow-md hover:border-limeu transition-all flex flex-col justify-between gap-4">
        <div class="space-y-3">
          <div class="flex items-center justify-between gap-2">
            <span class="px-2.5 py-1 rounded-full bg-canvas border border-gray-200 text-[11px] font-bold text-charcoal">${escapeHtml(p.category)} • ${escapeHtml(p.type)}</span>
            <div class="flex items-center gap-1.5">
              <span class="px-2.5 py-1 rounded-full bg-limeu-soft text-limeu-dark text-[11px] font-extrabold">${p.match}% Match</span>
              <button type="button" onclick="toggleSaveProject('${p.id}')" title="Save Idea" class="p-1.5 rounded-full hover:bg-canvas text-limeu-dark">${isSaved ? icon("bookmark", "w-4 h-4") : icon("bookmarks", "w-4 h-4")}</button>
            </div>
          </div>
          <div>
            <h3 class="font-extrabold text-lg text-charcoal">${escapeHtml(p.title)}</h3>
            <p class="text-xs text-muted mt-1 line-clamp-2">${escapeHtml(p.description)}</p>
          </div>
          <div class="flex flex-wrap gap-1.5">
            ${p.skills.map((s) => `<span class="px-2 py-0.5 rounded-md bg-canvas text-[11px] font-medium text-charcoal">${escapeHtml(s)}</span>`).join("")}
          </div>
        </div>
        <div class="space-y-3 pt-3 border-t border-gray-100">
          <div class="flex items-center justify-between text-[11px] text-muted">
            <span class="inline-flex items-center gap-1">${icon("building", "w-3.5 h-3.5")} ${escapeHtml(p.college)} ${p.crossCollege ? `• ${icon("globe", "w-3.5 h-3.5 inline")} Cross-College` : ""}</span>
            <span class="font-semibold text-charcoal">${p.members.length}/${p.teamSize} Joined</span>
          </div>
          <div class="text-[11px] text-muted"><strong class="text-charcoal">Needed:</strong> ${p.neededRoles.map((r) => escapeHtml(r)).join(", ")}</div>
          <button type="button" onclick="openProjectModal('${p.id}')" class="w-full py-2.5 rounded-xl bg-charcoal hover:bg-neutral-800 text-white text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1">View Details & Apply ${icon("arrowRight", "w-3.5 h-3.5")}</button>
        </div>
      </div>`;
    })
    .join("");
}

async function toggleSaveProject(id) {
  try {
    const saved = state.savedIds.includes(id);
    await API.setSaved(state.user.id, id, !saved);
    state.savedIds = saved ? state.savedIds.filter((x) => x !== id) : state.savedIds.concat(id);
    showToast(saved ? "Removed from saved opportunities" : "Saved to your opportunities");
    renderMarketplace();
  } catch (err) {
    toastError(err);
  }
}

function matchReason(s) {
  const userSkills = (state.user?.skills || []).map((x) => x.toLowerCase());
  const common = (s.skills || []).filter((sk) => userSkills.includes(sk.toLowerCase()));
  if (common.length) return `You both know ${common.slice(0, 2).join(" and ")}`;
  const userInterests = (state.user?.interests || []).map((x) => x.toLowerCase());
  const sharedInterest = (s.interests || []).find((i) => userInterests.includes(i.toLowerCase()));
  if (sharedInterest) return `Shared interest in ${sharedInterest}`;
  if (s.workStyle && state.user?.workStyle && s.workStyle === state.user.workStyle) {
    return `Same work style (${s.workStyle})`;
  }
  if (s.role && state.user?.role) return `${s.role} + ${state.user.role} — complementary roles`;
  return "Strong skill overlap for your projects";
}

function renderTeammates() {
  const preview = document.getElementById("matchSkillsPreview");
  if (preview && state.user) preview.textContent = (state.user.skills || []).slice(0, 4).join(", ");

  const q = ((document.getElementById("teammateSearch") || {}).value || "").toLowerCase();
  const role = (document.getElementById("teammateRole") || {}).value || "All";
  const avail = (document.getElementById("teammateAvailability") || {}).value || "All";

  const statsEl = document.getElementById("teammateStats");
  if (statsEl) {
    const builders = state.students.length + (state.user ? 1 : 0);
    const colleges = new Set();
    if (state.user?.college) colleges.add(state.user.college.toLowerCase());
    state.students.forEach((s) => {
      if (s.college) colleges.add(s.college.toLowerCase());
    });
    const skillCounts = {};
    const allSkills = [...(state.user?.skills || []), ...state.students.flatMap((s) => s.skills || [])];
    allSkills.forEach((sk) => {
      const k = sk.toLowerCase();
      skillCounts[k] = (skillCounts[k] || 0) + 1;
    });
    const topSkills = Object.entries(skillCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([k]) => k);
    statsEl.innerHTML = `
      <div class="bg-white rounded-2xl border border-gray-200 p-4"><div class="text-2xl font-black text-charcoal">${builders}</div><div class="text-xs text-muted">Builders</div></div>
      <div class="bg-white rounded-2xl border border-gray-200 p-4"><div class="text-2xl font-black text-charcoal">${colleges.size}</div><div class="text-xs text-muted">Colleges</div></div>
      <div class="bg-white rounded-2xl border border-gray-200 p-4"><div class="text-sm font-black text-limeu-dark leading-tight">${topSkills.length ? topSkills.join(", ") : "—"}</div><div class="text-xs text-muted mt-1">In-demand skills</div></div>`;
  }

  const list = state.students
    .filter((s) => !state.blockedIds.includes(s.id))
    .map((s) => Object.assign({}, s, { match: computeMatchScore(s.skills) }))
    .filter((s) => {
      if (role !== "All" && s.role !== role) return false;
      if (avail !== "All" && s.availability !== avail) return false;
      if (q) {
        const hay = [s.name, s.college, s.dept, s.role, ...s.skills, ...s.interests].join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => b.match - a.match);

  const grid = document.getElementById("teammatesGrid");
  if (!grid) return;

  if (!list.length) {
    grid.innerHTML =
      '<div class="col-span-full bg-white rounded-2xl border border-gray-200 p-10 text-center text-sm text-muted">No matching teammates yet. Invite friends to sign up and build your network.</div>';
    return;
  }

  grid.innerHTML = list
    .map((s) => {
      const avatar = s.avatarUrl
        ? `<img src="${s.avatarUrl}" alt="${escapeHtml(s.name)}" class="w-11 h-11 rounded-full object-cover shrink-0" />`
        : `<div class="w-11 h-11 rounded-full bg-charcoal text-limeu font-extrabold text-sm flex items-center justify-center shrink-0">${escapeHtml(s.initials)}</div>`;

      return `
      <div class="bg-white rounded-2xl border border-gray-200 p-5 shadow-sm hover:border-limeu transition-all flex flex-col justify-between gap-4">
        <div class="space-y-3">
          <div class="flex items-start justify-between gap-3">
            <div class="flex items-center gap-3">
              ${avatar}
              <div>
                <div class="font-bold text-base text-charcoal flex items-center gap-1.5">
                  <span>${escapeHtml(s.name)}</span>
                  ${s.verified ? `<span class="w-4 h-4 rounded-full bg-emerald-500 text-white inline-flex items-center justify-center">${icon("check", "w-3 h-3")}</span>` : ""}
                </div>
                <div class="text-xs text-muted">${escapeHtml(s.college)}${s.sem ? " • " + escapeHtml(s.sem) : ""}</div>
              </div>
            </div>
            <span class="px-2.5 py-1 rounded-full bg-limeu-soft text-limeu-dark text-[11px] font-extrabold shrink-0">${s.match}% Match</span>
          </div>
          <div class="inline-block px-2.5 py-0.5 rounded-full bg-canvas border border-gray-200 text-[11px] font-semibold text-charcoal">${escapeHtml(s.role)} • ${escapeHtml(s.availability)}</div>
          <div class="text-[11px] font-semibold text-limeu-dark">Why you match: ${escapeHtml(matchReason(s))}</div>
          <p class="text-xs text-muted leading-relaxed">${escapeHtml(s.bio)}</p>
          <div class="flex flex-wrap gap-1.5">
            ${s.skills.map((sk) => `<span class="px-2 py-0.5 rounded-md bg-canvas text-[11px] font-medium text-charcoal">${escapeHtml(sk)}</span>`).join("")}
          </div>
        </div>
        <div class="pt-3 border-t border-gray-100 flex items-center gap-2">
          <button type="button" onclick="openStudentModal('${s.id}')" class="flex-1 py-2 rounded-xl bg-charcoal hover:bg-neutral-800 text-white text-xs font-semibold">Profile & Invite</button>
          <button type="button" onclick="connectStudent('${s.id}')" class="px-3.5 py-2 rounded-xl bg-canvas hover:bg-gray-200 text-charcoal text-xs font-semibold border border-gray-200">Connect</button>
        </div>
      </div>`;
    })
    .join("");
}

async function connectStudent(id) {
  const student = state.students.find((s) => s.id === id);
  try {
    await API.connect(state.user.id, id);
    showToast("Connection request sent to " + (student ? student.name : "student"));
    scheduleRefresh();
  } catch (err) {
    toastError(err);
  }
}

async function acceptConnectionRequest(id) {
  const conn = state.connections.find((c) => c.id === id);
  try {
    await API.updateConnection(id, "accepted");
    if (conn) await API.notifyUser(conn.userId, "accepted your connection request.");
    await refreshAll();
    showToast("Connection accepted");
  } catch (err) {
    toastError(err);
  }
}

async function declineConnectionRequest(id) {
  const conn = state.connections.find((c) => c.id === id);
  try {
    await API.updateConnection(id, "rejected");
    if (conn) await API.notifyUser(conn.userId, "declined your connection request.");
    await refreshAll();
    showToast("Connection declined");
  } catch (err) {
    toastError(err);
  }
}

async function cancelConnectionRequest(id) {
  try {
    await API.deleteConnection(id);
    await refreshAll();
    showToast("Connection request cancelled");
  } catch (err) {
    toastError(err);
  }
}

async function removeConnection(id) {
  if (!confirm("Remove this connection?")) return;
  try {
    await API.deleteConnection(id);
    await refreshAll();
    showToast("Connection removed");
  } catch (err) {
    toastError(err);
  }
}

function renderConnections() {
  const list = document.getElementById("connList");
  const count = document.getElementById("connCount");
  if (!list) return;

  const conns = state.connections || [];
  const pending = conns.filter((c) => c.status === "pending" && c.direction === "incoming");
  const outgoing = conns.filter((c) => c.status === "pending" && c.direction === "outgoing");
  const accepted = conns.filter((c) => c.status === "accepted");

  if (count) count.textContent = pending.length ? pending.length + " pending" : "";

  if (!conns.length) {
    list.innerHTML = '<div class="text-xs text-muted py-4 text-center">No connection requests yet.</div>';
    return;
  }

  const item = (c) => {
    let actions;
    if (c.direction === "incoming" && c.status === "pending") {
      actions = `<div class="flex gap-1.5 shrink-0">
        <button type="button" onclick="acceptConnection('${c.id}')" class="px-2.5 py-1 rounded-lg bg-charcoal text-white text-[11px] font-semibold">Accept</button>
        <button type="button" onclick="declineConnection('${c.id}')" class="px-2.5 py-1 rounded-lg bg-white border border-gray-300 text-[11px] font-semibold">Decline</button>
      </div>`;
    } else if (c.status === "pending") {
      actions = '<span class="text-[11px] font-semibold text-amber-700 shrink-0">Pending</span>';
    } else if (c.status === "accepted") {
      actions = '<span class="text-[11px] font-semibold text-emerald-700 shrink-0">Connected</span>';
    } else {
      actions = '<span class="text-[11px] font-semibold text-muted shrink-0">Declined</span>';
    }

    return `<div class="p-3 rounded-xl bg-canvas border border-gray-200 flex items-center justify-between gap-2">
      <div class="flex items-center gap-2 min-w-0">
        <div class="w-8 h-8 rounded-full bg-charcoal text-limeu font-bold text-[11px] flex items-center justify-center shrink-0">${escapeHtml(c.initials)}</div>
        <div class="min-w-0">
          <div class="text-xs font-bold text-charcoal truncate">${escapeHtml(c.name)}</div>
          <div class="text-[11px] text-muted truncate">${escapeHtml(c.college || "")}${c.direction === "incoming" ? " • incoming" : " • outgoing"}</div>
        </div>
      </div>
      ${actions}
    </div>`;
  };

  const ordered = pending.concat(outgoing, accepted);
  list.innerHTML = ordered.map(item).join("");
}

async function acceptConnection(connId) {
  try {
    const conn = state.connections.find((c) => c.id === connId);
    await API.updateConnection(connId, "accepted");
    if (conn) await API.notifyUser(conn.userId, "accepted your connection request.");
    await refreshAll();
    showToast("Connection accepted");
  } catch (err) {
    toastError(err);
  }
}

async function declineConnection(connId) {
  try {
    const conn = state.connections.find((c) => c.id === connId);
    await API.updateConnection(connId, "rejected");
    if (conn) await API.notifyUser(conn.userId, "declined your connection request.");
    await refreshAll();
    showToast("Connection declined");
  } catch (err) {
    toastError(err);
  }
}

async function enablePushNotifications() {
  if (!window.Push) {
    showToast("Push notifications are not supported in this browser.");
    return;
  }
  try {
    const enabled = await window.Push.enable();
    showToast(enabled ? "Push notifications enabled" : "Push notifications were not enabled");
  } catch (err) {
    toastError(err);
  }
}

function renderWorkspaces() {
  const mine = myProjects();
  const listEl = document.getElementById("workspaceList");
  const body = document.getElementById("workspaceBody");
  if (!listEl || !body) return;

  if (!mine.length) {
    listEl.innerHTML = '<div class="text-xs text-muted p-2">No workspaces yet. Post or join a project!</div>';
    body.innerHTML =
      '<div class="text-center text-sm text-muted py-10">You have not joined or created a project yet. Explore ideas and send a collaboration request to unlock workspaces.</div>';
    return;
  }

  const active = mine.find((p) => p.id === state.activeWorkspaceId) || mine[0];
  state.activeWorkspaceId = active.id;

  const sameProject = state._renderedWsId === active.id;
  const prev = sameProject
    ? {
        chat: (document.getElementById("wsChatInput") || {}).value || "",
        task: (document.getElementById("wsTaskTitle") || {}).value || "",
        resTitle: (document.getElementById("wsResTitle") || {}).value || "",
        resUrl: (document.getElementById("wsResUrl") || {}).value || ""
      }
    : { chat: "", task: "", resTitle: "", resUrl: "" };
  state._renderedWsId = active.id;

  listEl.innerHTML = mine
    .map(
      (p) => `
      <button type="button" onclick="selectWorkspace('${p.id}')" class="w-full text-left px-3 py-2.5 rounded-xl text-xs font-semibold transition-all flex items-center justify-between ${p.id === active.id ? "bg-charcoal text-white" : "hover:bg-canvas text-charcoal"}">
        <span class="truncate">${escapeHtml(p.title)}</span>
        <span class="text-[10px] px-1.5 py-0.5 rounded ${p.id === active.id ? "bg-limeu text-charcoal" : "bg-gray-200 text-charcoal"}">${p.members.length}</span>
      </button>`
    )
    .join("");

  const doneCount = active.tasks.filter((t) => t.status === "Done").length;
  const totalTasks = active.tasks.length;
  const pct = totalTasks ? Math.round((doneCount / totalTasks) * 100) : 0;

  const header = document.getElementById("workspaceHeader");
  if (header) {
    header.innerHTML = `
      <div>
        <div class="flex items-center gap-2">
          <h2 class="text-xl font-extrabold text-charcoal">${escapeHtml(active.title)}</h2>
          <span class="px-2.5 py-0.5 rounded-full bg-limeu-soft text-limeu-dark text-[11px] font-bold">${escapeHtml(active.category)}</span>
          ${active.completed ? `<span class="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-bold inline-flex items-center gap-1">${icon("check", "w-3 h-3")} Showcased</span>` : ""}
        </div>
        <p class="text-xs text-muted mt-0.5">${escapeHtml(active.tagline)} • ${active.members.length} members</p>
      </div>
      <div class="flex items-center gap-3">
        <div class="text-right">
          <div class="text-[11px] font-bold text-charcoal">Progress: ${pct}%</div>
          <div class="w-28 h-2 rounded-full bg-gray-200 overflow-hidden mt-1">
            <div class="h-full bg-limeu" style="width:${pct}%"></div>
          </div>
        </div>
      </div>`;
  }

  document.querySelectorAll(".ws-tab-btn").forEach((b) => {
    const isAct = b.dataset.wstab === state.activeWorkspaceTab;
    b.classList.toggle("border-charcoal", isAct);
    b.classList.toggle("text-charcoal", isAct);
    b.classList.toggle("text-muted", !isAct);
  });

  if (state.activeWorkspaceTab === "chat") {
    const msgs = active.messages || [];
    body.innerHTML = `
      <div class="flex items-center justify-between mb-2">
        <div class="text-[11px] font-bold text-muted uppercase tracking-wider">Team Chat</div>
        <button type="button" onclick="aiSummarizeChat('${active.id}')" class="text-[11px] font-bold text-limeu-dark">AI Summary</button>
      </div>
      <div class="space-y-3 max-h-80 overflow-y-auto mb-4 pr-1">
        ${msgs.length ? msgs.map((m) => `
          <div class="p-3 rounded-xl ${m.senderId === state.user.id ? "bg-limeu-soft/70 ml-8" : "bg-canvas mr-8"}">
            <div class="flex items-center justify-between text-[11px] mb-1">
              <span class="font-bold text-charcoal">${escapeHtml(m.sender)}</span>
              <span class="text-muted">${escapeHtml(m.time)}</span>
            </div>
            <div class="text-xs sm:text-sm text-charcoal">${escapeHtml(m.text)}</div>
          </div>`).join("") : '<div class="text-xs text-muted py-6 text-center">Start the team conversation!</div>'}
      </div>
      <form onsubmit="sendWorkspaceMessage(event, '${active.id}')" class="flex gap-2">
        <input id="wsChatInput" type="text" required placeholder="Message teammates or paste a link..." class="flex-1 px-4 py-2.5 rounded-xl bg-canvas border border-gray-200 text-sm focus:outline-none focus:border-charcoal" />
        <button type="submit" class="px-5 py-2.5 rounded-xl bg-charcoal text-white text-xs sm:text-sm font-semibold hover:bg-neutral-800">Send</button>
      </form>`;
  } else if (state.activeWorkspaceTab === "tasks") {
    const tasks = active.tasks || [];
    body.innerHTML = `
      <form onsubmit="addWorkspaceTask(event, '${active.id}')" class="flex flex-col sm:flex-row gap-2 mb-5">
        <input id="wsTaskTitle" type="text" required placeholder="New milestone or task..." class="flex-1 px-3.5 py-2 rounded-xl bg-canvas border border-gray-200 text-sm" />
        <select id="wsTaskAssignee" class="px-3 py-2 rounded-xl bg-canvas border border-gray-200 text-xs font-medium">
          ${active.memberIds.map((id, i) => `<option value="${id}">${escapeHtml(active.members[i] || "Member")}</option>`).join("")}
        </select>
        <button type="submit" class="px-4 py-2 rounded-xl bg-charcoal text-white text-xs font-semibold">+ Add Task</button>
      </form>
      <div class="space-y-2">
        ${tasks.length ? tasks.map((t) => `
          <div class="flex items-center justify-between p-3 rounded-xl bg-canvas border border-gray-200/80 gap-3">
            <div>
              <div class="text-sm font-semibold text-charcoal ${t.status === "Done" ? "line-through opacity-60" : ""}">${escapeHtml(t.title)}</div>
              <div class="text-[11px] text-muted">Assigned to ${escapeHtml(t.assignee)}</div>
            </div>
            <div class="flex items-center gap-2">
              <button type="button" onclick="openTaskVerificationModal('${t.id}', '${escapeHtml(t.title).replace(/'/g, "\\'")}')" title="Verify contribution" class="px-2 py-1 rounded-full text-[11px] font-bold bg-white border border-gray-200 text-charcoal hover:border-limeu inline-flex items-center gap-1">${icon("check", "w-3 h-3")} Verify</button>
              <button type="button" onclick="cycleTaskStatus('${active.id}', '${t.id}')" class="px-3 py-1 rounded-full text-[11px] font-bold ${t.status === "Done" ? "bg-emerald-100 text-emerald-800" : t.status === "In Progress" ? "bg-limeu-soft text-limeu-dark" : "bg-gray-200 text-charcoal"}">${escapeHtml(t.status)}</button>
            </div>
          </div>`).join("") : '<div class="text-xs text-muted py-6 text-center">No tasks yet. Add your first milestone above.</div>'}
      </div>
      <div class="mt-5 bg-white rounded-2xl border border-gray-200 p-4">
        <h3 class="text-xs font-bold uppercase tracking-wider text-muted mb-3">Project Timeline</h3>
        ${renderGantt(active)}
      </div>`;
  } else if (state.activeWorkspaceTab === "resources") {
    const res = active.resources || [];
    body.innerHTML = `
      <form onsubmit="addWorkspaceResource(event, '${active.id}')" class="flex flex-col sm:flex-row gap-2 mb-5">
        <input id="wsResTitle" type="text" required placeholder="Resource label (e.g. GitHub Repo)" class="flex-1 px-3.5 py-2 rounded-xl bg-canvas border border-gray-200 text-sm" />
        <input id="wsResUrl" type="url" required placeholder="https://..." class="flex-1 px-3.5 py-2 rounded-xl bg-canvas border border-gray-200 text-sm" />
        <button type="submit" class="px-4 py-2 rounded-xl bg-charcoal text-white text-xs font-semibold">+ Add Link</button>
      </form>
      <div class="grid sm:grid-cols-2 gap-3">
        ${res.length ? res.map((r) => `
          <a href="${escapeHtml(r.url)}" target="_blank" rel="noopener noreferrer" class="p-3.5 rounded-xl bg-canvas border border-gray-200 hover:border-limeu flex items-center justify-between">
            <span class="text-sm font-semibold text-charcoal truncate">${escapeHtml(r.title)}</span>
            <span class="text-xs font-bold text-limeu-dark">${icon("arrowUpRight", "w-3.5 h-3.5")}</span>
          </a>`).join("") : '<div class="col-span-full text-xs text-muted py-4 text-center">No shared resources yet.</div>'}
      </div>`;
  } else if (state.activeWorkspaceTab === "build") {
    body.innerHTML = '<div class="text-xs text-muted py-4 text-center">Loading build log…</div>';
    API.listProjectUpdates(active.id)
      .then((updates) => {
        const target = document.getElementById("workspaceBody");
        if (target && state.activeWorkspaceTab === "build" && state.activeWorkspaceId === active.id) {
          target.innerHTML = renderBuildLogHtml(active, updates);
        }
      })
      .catch(() => {});
  } else if (state.activeWorkspaceTab === "team") {
    const reqs = active.pendingRequests || [];
    body.innerHTML = `
      <div class="space-y-6">
        ${renderTeamHealth(active)}
        <div id="focusPresence"></div>
        <div id="availabilityBox"></div>
        <div>
          <h3 class="text-xs font-bold uppercase tracking-wider text-muted mb-2.5">Active Team Members (${active.members.length}/${active.teamSize})</h3>
          <div class="flex flex-wrap gap-2">
            ${active.members.map((m) => `<span class="px-3.5 py-1.5 rounded-full bg-canvas border border-gray-200 text-xs font-semibold text-charcoal inline-flex items-center gap-1">${icon("user", "w-3.5 h-3.5")} ${escapeHtml(m)}</span>`).join("")}
          </div>
        </div>
        <div>
          <h3 class="text-xs font-bold uppercase tracking-wider text-muted mb-2.5">Pending Join Requests (${reqs.length})</h3>
          <div class="space-y-2.5">
            ${reqs.length ? reqs.map((r) => `
              <div class="p-3.5 rounded-xl bg-canvas border border-gray-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div class="font-bold text-sm text-charcoal">${escapeHtml(r.name)} <span class="text-xs font-normal text-muted">• ${escapeHtml(r.college)}</span></div>
                  <div class="text-xs text-limeu-dark font-semibold">Role: ${escapeHtml(r.role)}</div>
                  <div class="text-xs text-muted mt-0.5">"${escapeHtml(r.pitch)}"</div>
                </div>
                <div class="flex items-center gap-2 shrink-0">
                  <button type="button" onclick="handleJoinRequest('${active.id}', '${r.id}', true)" class="px-3.5 py-1.5 rounded-lg bg-charcoal text-white text-xs font-semibold hover:bg-neutral-800">Approve</button>
                  <button type="button" onclick="handleJoinRequest('${active.id}', '${r.id}', false)" class="px-3.5 py-1.5 rounded-lg bg-white border border-gray-300 text-xs font-semibold">Decline</button>
                </div>
              </div>`).join("") : '<div class="text-xs text-muted">No pending requests right now.</div>'}
          </div>
        </div>
        <div class="flex gap-2 pt-4 border-t border-gray-100">
          <button type="button" onclick="generateTeamCharter('${active.id}')" class="px-4 py-2 rounded-full bg-limeu-soft text-charcoal text-xs font-bold">Team Charter</button>
          <button type="button" onclick="generateRetrospective('${active.id}')" class="px-4 py-2 rounded-full bg-canvas border border-gray-200 text-xs font-bold">Retrospective</button>
        </div>
        <div class="pt-4 border-t border-gray-100 flex items-center justify-between">
          <div>
            <div class="font-bold text-sm text-charcoal">Public Portfolio Showcase</div>
            <div class="text-xs text-muted">Mark project completed to feature it in the public showcase.</div>
          </div>
          <button type="button" onclick="toggleShowcase('${active.id}')" class="px-4 py-2 rounded-full text-xs font-bold ${active.completed ? "bg-emerald-100 text-emerald-800" : "bg-limeu text-charcoal"}">
            ${active.completed ? "Showcased Publicly" : "Publish to Showcase"}
          </button>
        </div>
      </div>`;
  }

  if (prev.chat) {
    const c = document.getElementById("wsChatInput");
    if (c) c.value = prev.chat;
  }
  if (prev.task) {
    const t = document.getElementById("wsTaskTitle");
    if (t) t.value = prev.task;
  }
  if (prev.resTitle) {
    const t = document.getElementById("wsResTitle");
    if (t) t.value = prev.resTitle;
  }
  if (prev.resUrl) {
    const u = document.getElementById("wsResUrl");
    if (u) u.value = prev.resUrl;
  }
}

function selectWorkspace(id) {
  state.activeWorkspaceId = id;
  renderWorkspaces();
}

function switchWorkspaceTab(tab) {
  state.activeWorkspaceTab = tab;
  renderWorkspaces();
}

async function sendWorkspaceMessage(e, projId) {
  e.preventDefault();
  const input = document.getElementById("wsChatInput");
  const text = input ? input.value.trim() : "";
  if (!text) return;
  const project = state.projects.find((x) => x.id === projId);
  if (!project) return;

  input.value = "";
  const tempId = "temp-" + Date.now();
  project.messages = project.messages || [];
  project.messages.push({ id: tempId, sender: state.user.name, senderId: state.user.id, text, time: "Just now" });
  renderWorkspaces();

  try {
    const row = await API.sendMessage(projId, state.user.id, text);
    const idx = project.messages.findIndex((m) => m.id === tempId);
    if (idx >= 0) {
      project.messages[idx] = {
        id: row.id,
        sender: state.user.name,
        senderId: row.sender_id,
        text: row.text,
        time: API.formatTime(row.created_at)
      };
    }
    renderWorkspaces();
    parseMentions(projId, text);
  } catch (err) {
    project.messages = project.messages.filter((m) => m.id !== tempId);
    if (input) input.value = text;
    renderWorkspaces();
    toastError(err);
  }
}

async function parseMentions(projId, text) {
  try {
    const project = state.projects.find((x) => x.id === projId);
    if (!project) return;
    const handles = (text.match(/@([A-Za-z0-9_]+)/g) || []);
    const names = handles.map((h) => h.slice(1).toLowerCase());
    if (!names.length) return;
    const mentioned = (project.memberIds || []).filter((id) => {
      const s = state.students.find((x) => x.id === id);
      const nm = (s?.name || "").toLowerCase().replace(/\s+/g, "");
      return names.some((n) => nm.includes(n) || n.includes(nm));
    });
    for (const uid of mentioned) {
      if (uid === state.user.id) continue;
      await API.notifyUser(uid, state.user.name + " mentioned you in " + project.title);
    }
  } catch (_) {}
}

async function addWorkspaceTask(e, projId) {
  e.preventDefault();
  const title = (document.getElementById("wsTaskTitle") || {}).value || "";
  const assigneeId = (document.getElementById("wsTaskAssignee") || {}).value || null;
  const project = state.projects.find((x) => x.id === projId);
  if (!project || !title.trim()) return;

  try {
    await API.createTask(projId, title.trim(), assigneeId);
    const assigneeName =
      state.students.find((s) => s.id === assigneeId)?.name ||
      (state.user.id === assigneeId ? state.user.name : "Unassigned");
    project.tasks = project.tasks || [];
    project.tasks.push({ id: "temp-" + Date.now(), title: title.trim(), assignee: assigneeName, assigneeId, status: "To Do" });
    renderWorkspaces();
    scheduleRefresh();
  } catch (err) {
    toastError(err);
  }
}

async function cycleTaskStatus(projId, taskId) {
  const project = state.projects.find((x) => x.id === projId);
  const task = (project?.tasks || []).find((x) => x.id === taskId);
  if (!task) return;
  const order = ["To Do", "In Progress", "Done"];
  const next = order[(order.indexOf(task.status) + 1) % order.length];

  try {
    await API.updateTaskStatus(taskId, next);
    task.status = next;
    renderWorkspaces();
  } catch (err) {
    toastError(err);
  }
}

async function addWorkspaceResource(e, projId) {
  e.preventDefault();
  const title = ((document.getElementById("wsResTitle") || {}).value || "").trim();
  const url = ((document.getElementById("wsResUrl") || {}).value || "").trim();
  const project = state.projects.find((x) => x.id === projId);
  if (!project || !title || !url) return;

  try {
    await API.createResource(projId, title, url, state.user.id);
    project.resources = project.resources || [];
    project.resources.push({ id: "temp-" + Date.now(), title, url });
    renderWorkspaces();
    scheduleRefresh();
  } catch (err) {
    toastError(err);
  }
}

async function handleJoinRequest(projId, reqId, approve) {
  const project = state.projects.find((x) => x.id === projId);
  const req = project ? (project.pendingRequests || []).find((r) => r.id === reqId) : null;

  try {
    await API.reviewApplication(reqId, approve ? "Accepted" : "Rejected", state.user.id);

    if (project && approve && req) {
      project.pendingRequests = (project.pendingRequests || []).filter((r) => r.id !== reqId);
      if (!project.memberIds.includes(req.applicantId)) {
        project.memberIds = project.memberIds.concat(req.applicantId);
        project.members = project.members.concat(req.name);
      }
      project.messages = project.messages || [];
      project.messages.push({
        id: "temp-" + Date.now(),
        sender: state.user.name,
        senderId: state.user.id,
        text: req.role + " request accepted — welcome to the team!",
        time: "Just now"
      });
    } else if (project && !approve) {
      project.pendingRequests = (project.pendingRequests || []).filter((r) => r.id !== reqId);
    }
    renderWorkspaces();

    showToast(approve ? "Applicant added to the team!" : "Request declined");
    await refreshAll();
  } catch (err) {
    toastError(err);
    await refreshAll();
  }
}

async function toggleShowcase(projId) {
  const project = state.projects.find((x) => x.id === projId);
  if (!project) return;
  const next = !project.completed;
  project.completed = next;
  renderWorkspaces();
  try {
    await API.updateProject(projId, { completed: next });
    showToast(next ? "Published to Public Showcase!" : "Removed from Showcase");
  } catch (err) {
    project.completed = !next;
    renderWorkspaces();
    toastError(err);
  }
}

function switchHackathonTab(tab) {
  state.activeHackathonTab = tab;
  renderHackathons();
}

function renderHackathons() {
  document.querySelectorAll(".htab-btn").forEach((b) => {
    b.classList.toggle("tab-pill-active", b.dataset.htab === state.activeHackathonTab);
  });

  const container = document.getElementById("hackathonsContent");
  if (!container) return;

  if (state.activeHackathonTab === "events") {
    container.innerHTML = `<div class="grid md:grid-cols-3 gap-6">${state.events.length ? state.events.map((ev) => `
      <div class="bg-white rounded-2xl border border-gray-200 p-6 shadow-sm flex flex-col justify-between gap-4">
        <div class="space-y-2.5">
          <div class="flex items-center justify-between text-xs">
            <span class="px-2.5 py-0.5 rounded-full bg-limeu-soft text-limeu-dark font-bold">${escapeHtml(ev.tag)}</span>
            <span class="text-muted font-medium">${escapeHtml(ev.mode)}</span>
          </div>
          <div class="flex items-center gap-2">
            <h3 class="font-extrabold text-lg text-charcoal">${escapeHtml(ev.title)}</h3>
            ${ev.completed ? `<span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold inline-flex items-center gap-1">${icon("check", "w-3 h-3")} Completed</span>` : ""}
          </div>
          <div class="text-xs font-semibold text-charcoal inline-flex items-center gap-1">${icon("calendar", "w-3.5 h-3.5")} ${escapeHtml(ev.date)} • ${escapeHtml(ev.organizer)}</div>
          <p class="text-xs text-muted leading-relaxed">${escapeHtml(ev.desc)}</p>
        </div>
        <div class="flex gap-2 pt-3 border-t border-gray-100">
          <button type="button" onclick="toggleEventRSVP('${ev.id}')" class="flex-1 py-2 rounded-xl text-xs font-semibold ${ev.registered ? "bg-emerald-100 text-emerald-800" : "bg-charcoal text-white hover:bg-neutral-800"}">
            ${ev.registered ? "Registered" : "RSVP / Register"}
          </button>
          <button type="button" onclick="navigateTo('teammates')" class="px-3 py-2 rounded-xl bg-canvas border border-gray-200 text-xs font-semibold hover:bg-gray-200">Find Team</button>
        </div>
        ${ev.organizerId === state.user.id ? `<div class="flex gap-2 pt-3 border-t border-gray-100">
          <button type="button" onclick="toggleEventCompleted('${ev.id}')" class="flex-1 py-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1 ${ev.completed ? "bg-emerald-100 text-emerald-800" : "bg-canvas border border-gray-200"}">${ev.completed ? icon("check", "w-3.5 h-3.5") + " Completed" : "Mark Completed"}</button>
          <button type="button" onclick="deleteEvent('${ev.id}')" class="px-3 py-2 rounded-xl bg-white border border-red-200 text-red-600 text-xs font-semibold">Delete</button>
        </div>` : ""}
      </div>`).join("") : '<div class="col-span-full bg-white rounded-2xl border border-gray-200 p-8 text-center text-sm text-muted">No events yet. Organize the first hackathon or workshop.</div>'}</div>`;
  } else if (state.activeHackathonTab === "communities") {
    container.innerHTML = `<div class="grid sm:grid-cols-2 gap-5">${state.communities.length ? state.communities.map((c) => `
      <div class="bg-white rounded-2xl border border-gray-200 p-6 shadow-sm flex items-center justify-between gap-4">
        <div>
          <h3 class="font-extrabold text-base text-charcoal">${escapeHtml(c.name)}</h3>
          <p class="text-xs text-muted mt-1">${escapeHtml(c.focus)}</p>
          <div class="text-xs font-bold text-limeu-dark mt-2 inline-flex items-center gap-1">${icon("users", "w-3.5 h-3.5")} ${escapeHtml(c.members)}</div>
        </div>
        <button type="button" onclick="toggleCommunity('${c.id}', ${c.joined ? "false" : "true"})" class="px-4 py-2 rounded-full text-xs font-semibold shrink-0 ${c.joined ? "bg-emerald-100 text-emerald-800" : "bg-charcoal text-white hover:bg-neutral-800"}">
          ${c.joined ? "Joined" : "Join Space"}
        </button>
      </div>`).join("") : '<div class="col-span-full bg-white rounded-2xl border border-gray-200 p-8 text-center text-sm text-muted">No communities yet.</div>'}</div>`;
  } else if (state.activeHackathonTab === "opportunities") {
    container.innerHTML = `
      <div class="flex items-center justify-between mb-4">
        <h2 class="font-bold text-lg text-charcoal">Opportunity Board</h2>
        <button type="button" onclick="openOpportunityModal()" class="px-4 py-2 rounded-full bg-charcoal text-white text-xs font-semibold">Post Opportunity</button>
      </div>
      <div class="grid md:grid-cols-2 gap-4">${(state.opportunities || []).map((o) => `
        <div class="bg-white rounded-2xl border border-gray-200 p-5">
          <div class="text-xs font-bold text-limeu-dark">${escapeHtml(o.category)}</div>
          <h3 class="font-extrabold text-base text-charcoal mt-1">${escapeHtml(o.title)}</h3>
          <p class="text-xs text-muted mt-1">${escapeHtml(o.org)}</p>
          <p class="text-xs text-muted mt-2">${escapeHtml(o.description)}</p>
          ${o.contact_url ? `<a href="${escapeHtml(o.contact_url)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 mt-3 text-xs font-bold text-limeu-dark">Apply / Contact ${icon("arrowRight", "w-3.5 h-3.5")}</a>` : ""}
        </div>`).join("") || '<div class="col-span-full bg-white rounded-2xl border border-gray-200 p-8 text-center text-sm text-muted">No opportunities yet.</div>'}</div>`;
  } else if (state.activeHackathonTab === "officehours") {
    container.innerHTML = `
      <div class="flex items-center justify-between mb-4">
        <h2 class="font-bold text-lg text-charcoal">Mentor Office Hours</h2>
        <button type="button" onclick="openOfficeHourModal()" class="px-4 py-2 rounded-full bg-charcoal text-white text-xs font-semibold">Host Office Hours</button>
      </div>
      <div class="grid md:grid-cols-2 gap-4">${(state.officeHours || []).map((o) => {
        const booked = (state.officeHourBookings || []).includes(o.id);
        return `<div class="bg-white rounded-2xl border border-gray-200 p-5 flex items-center justify-between gap-3">
          <div class="min-w-0">
            <h3 class="font-extrabold text-base text-charcoal">${escapeHtml(o.title)}</h3>
            <p class="text-xs text-muted mt-1">${escapeHtml(o.mentorName)} • ${escapeHtml(o.date)} • ${escapeHtml(o.mode)}</p>
          </div>
          <button type="button" onclick="toggleOfficeHourBooking('${o.id}')" class="px-4 py-2 rounded-full text-xs font-semibold shrink-0 inline-flex items-center gap-1 ${booked ? "bg-emerald-100 text-emerald-800" : "bg-charcoal text-white"}">${booked ? "Booked " + icon("check", "w-3.5 h-3.5") : "Book"}</button>
        </div>`;
      }).join("") || '<div class="col-span-full bg-white rounded-2xl border border-gray-200 p-8 text-center text-sm text-muted">No office hours yet.</div>'}</div>`;
  } else {
    const completed = state.projects.filter((p) => p.completed);
    container.innerHTML = `<div class="grid md:grid-cols-2 lg:grid-cols-3 gap-6">${completed.length ? completed.map((p) => `
      <div class="bg-white rounded-2xl border border-gray-200 p-6 shadow-sm space-y-3">
        <span class="px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-bold inline-flex items-center gap-1">${icon("check", "w-3 h-3")} Completed Build</span>
        <h3 class="font-extrabold text-lg text-charcoal">${escapeHtml(p.title)}</h3>
        <p class="text-xs text-muted">${escapeHtml(p.description)}</p>
        <div class="text-xs font-semibold text-charcoal">Team: ${p.members.map((m) => escapeHtml(m)).join(", ")}</div>
        <button type="button" onclick="openProjectModal('${p.id}')" class="text-xs font-bold text-limeu-dark hover:underline inline-flex items-center gap-1">View Portfolio Details ${icon("arrowRight", "w-3.5 h-3.5")}</button>
      </div>`).join("") : '<div class="col-span-full bg-white rounded-2xl border border-gray-200 p-8 text-center text-sm text-muted">No completed projects showcased yet.</div>'}</div>`;
  }
}

async function toggleEventRSVP(id) {
  const ev = state.events.find((e) => e.id === id);
  if (!ev) return;
  const next = !ev.registered;
  ev.registered = next;
  renderHackathons();
  try {
    await API.setRsvp(id, state.user.id, next);
    showToast(next ? "Registered for " + ev.title + "!" : "Registration cancelled");
  } catch (err) {
    ev.registered = !next;
    renderHackathons();
    toastError(err);
  }
}

async function toggleEventCompleted(id) {
  const ev = state.events.find((e) => e.id === id);
  if (!ev) return;
  const next = !ev.completed;
  ev.completed = next;
  ev.completedAt = next ? new Date().toISOString() : null;
  renderHackathons();
  try {
    await API.setEventCompleted(id, next);
    showToast(next ? "Event marked completed" : "Event reopened");
  } catch (err) {
    ev.completed = !next;
    renderHackathons();
    toastError(err);
  }
}

async function deleteEvent(id) {
  if (!confirm("Delete this event? This cannot be undone.")) return;
  try {
    await API.deleteEvent(id);
    await refreshAll();
    showToast("Event deleted");
  } catch (err) {
    toastError(err);
  }
}

async function deleteProject(projId) {
  if (!confirm("Delete this project? This cannot be undone.")) return;
  try {
    await API.deleteProject(projId);
    closeModal();
    await refreshAll();
    showToast("Project deleted");
  } catch (err) {
    toastError(err);
  }
}

function openReportModal(targetType, targetId, targetName) {
  openModal(`
    <div class="flex items-center justify-between mb-4">
      <h2 class="text-lg font-black text-charcoal">Report ${escapeHtml(targetName || targetType)}</h2>
      <button type="button" onclick="closeModal()" class="p-1.5 rounded-full hover:bg-canvas text-muted">${icon("close", "w-4 h-4")}</button>
    </div>
    <form onsubmit="submitReport(event, '${targetType}', '${targetId}')" class="space-y-3 text-sm">
      <div>
        <label class="block text-xs font-bold text-muted uppercase mb-1">Reason</label>
        <select id="reportReason" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200">
          <option>Spam or misleading</option>
          <option>Harassment or hate</option>
          <option>Inappropriate content</option>
          <option>Impersonation</option>
          <option>Other</option>
        </select>
      </div>
      <div>
        <label class="block text-xs font-bold text-muted uppercase mb-1">Details (optional)</label>
        <textarea id="reportDetails" rows="2" placeholder="Add any context..." class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200"></textarea>
      </div>
      <button type="submit" class="w-full py-2.5 rounded-xl bg-charcoal text-white text-xs font-bold inline-flex items-center justify-center gap-1">Submit Report ${icon("arrowRight", "w-3.5 h-3.5")}</button>
    </form>
  `);
}

async function submitReport(e, targetType, targetId) {
  e.preventDefault();
  const reason = (document.getElementById("reportReason") || {}).value || "Other";
  const details = (document.getElementById("reportDetails") || {}).value.trim();
  try {
    await API.createReport({ reporterId: state.user.id, targetType, targetId, reason, details });
    closeModal();
    showToast("Report submitted. Thank you.");
  } catch (err) {
    toastError(err);
  }
}

async function unblockUser(id) {
  try {
    await API.unblockUser(state.user.id, id);
    state.blockedIds = state.blockedIds.filter((x) => x !== id);
    state.blockedUsers = (state.blockedUsers || []).filter((u) => u.id !== id);
    renderDashboard();
    showToast("User unblocked");
  } catch (err) {
    toastError(err);
  }
}

async function toggleCommunity(id, joined) {
  try {
    await API.setCommunityMembership(id, state.user.id, joined);
    const c = state.communities.find((x) => x.id === id);
    if (c) c.joined = joined;
    renderHackathons();
    showToast(joined ? "Joined the community!" : "Left the community");
  } catch (err) {
    toastError(err);
  }
}

/* ------------------------------------------------------- streak challenge */

async function loadChallenge() {
  if (state.challenge.loading) return;
  state.challenge.loading = true;
  state.challenge.loaded = false;
  renderChallenges();

  try {
    const userId = state.user.id;
    const connection = await API.getGithubConnection(userId);
    let data = { team: null, members: [], days: [], events: [] };
    if (connection) {
      data = await API.getChallengeData(userId);
    }
    state.challenge = {
      loading: false,
      loaded: true,
      connection,
      team: data.team,
      members: data.members || [],
      days: data.days || [],
      events: data.events || []
    };
  } catch (err) {
    console.error("[CollabU] challenge load failed", err);
    state.challenge = {
      loading: false,
      loaded: true,
      connection: null,
      team: null,
      members: [],
      days: [],
      events: [],
      error: err
    };
  }

  renderChallenges();
}

function renderChallenges() {
  const container = document.getElementById("challengeContent");
  if (!container) return;

  const c = state.challenge;

  if (!c.loaded && !c.loading) {
    loadChallenge();
    return;
  }
  if (c.loading && !c.loaded) {
    container.innerHTML =
      '<div class="text-center text-sm text-muted py-12">Loading streak challenge…</div>';
    return;
  }

  if (!c.connection) {
    container.innerHTML = `
      <div class="max-w-2xl mx-auto bg-white rounded-2xl border border-gray-200 p-8 text-center shadow-sm">
        <div class="mb-3">${icon("flame", "w-10 h-10 text-limeu-dark")}</div>
        <h1 class="text-2xl font-black text-charcoal">Team Streak Challenge</h1>
        <p class="text-sm text-muted mt-2 leading-relaxed">
          Connect your GitHub account to create or join a team. Keep at least 60% of the team pushing every UTC day to grow your streak. You get 3 Streak Saves to survive missed days.
        </p>
        <button type="button" onclick="connectGitHub()" class="mt-5 px-6 py-3 rounded-full bg-charcoal hover:bg-neutral-800 text-white text-sm font-bold inline-flex items-center gap-1">Connect GitHub ${icon("arrowRight", "w-4 h-4")}</button>
        <p class="text-[11px] text-muted mt-3">We request read access to your contributions and repo metadata. Tokens stay server-side.</p>
        <details class="mt-4 text-left">
          <summary class="text-xs font-semibold text-muted cursor-pointer">Use a Personal Access Token instead</summary>
          <form onsubmit="connectWithToken(event)" class="mt-2 space-y-2">
            <input id="ghToken" type="password" required placeholder="github_pat_..." class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200 text-sm" />
            <button type="submit" class="w-full py-2 rounded-xl border border-charcoal text-charcoal text-xs font-bold">Connect with Token</button>
            <p class="text-[11px] text-muted">Create a token with read:user and repo scopes at https://github.com/settings/tokens</p>
          </form>
        </details>
      </div>`;
    return;
  }

  if (!c.team) {
    container.innerHTML = `
      <div class="max-w-4xl mx-auto space-y-5">
        <div class="flex items-center gap-3">
          <div class="w-9 h-9 rounded-full bg-charcoal text-limeu font-black text-xs flex items-center justify-center">${escapeHtml(API.initialsOf(c.connection.github_login))}</div>
          <div>
            <div class="text-sm font-bold text-charcoal">Connected as @${escapeHtml(c.connection.github_login)}</div>
            <div class="text-[11px] text-muted">GitHub streak challenge</div>
          </div>
        </div>

        <div class="grid md:grid-cols-2 gap-5">
          <div class="bg-white rounded-2xl border border-gray-200 p-6 shadow-sm">
            <h2 class="font-bold text-lg text-charcoal">Create a Team</h2>
            <p class="text-xs text-muted mt-1 mb-4">Pick a shared repo and invite teammates with the code.</p>
            <form onsubmit="createChallengeTeam(event)" class="space-y-3">
              <div>
                <label class="block text-xs font-bold text-muted uppercase mb-1">Team name</label>
                <input id="challengeName" type="text" required placeholder="e.g. Midnight Builders" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200 text-sm" />
              </div>
              <div>
                <label class="block text-xs font-bold text-muted uppercase mb-1">Shared GitHub repo</label>
                <input id="challengeRepo" type="text" required placeholder="owner/repo" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200 text-sm" />
              </div>
              <button type="submit" class="w-full py-2.5 rounded-xl bg-charcoal text-white text-xs font-bold inline-flex items-center justify-center gap-1">Create Team ${icon("arrowRight", "w-3.5 h-3.5")}</button>
            </form>
          </div>

          <div class="bg-white rounded-2xl border border-gray-200 p-6 shadow-sm">
            <h2 class="font-bold text-lg text-charcoal">Join with Code</h2>
            <p class="text-xs text-muted mt-1 mb-4">Ask a teammate for their 8-character invite code.</p>
            <form onsubmit="joinChallengeTeam(event)" class="space-y-3">
              <div>
                <label class="block text-xs font-bold text-muted uppercase mb-1">Invite code</label>
                <input id="challengeCode" type="text" required placeholder="ABCD1234" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200 text-sm font-mono uppercase tracking-widest" />
              </div>
              <button type="submit" class="w-full py-2.5 rounded-xl border border-charcoal text-charcoal text-xs font-bold inline-flex items-center justify-center gap-1">Join Challenge ${icon("arrowRight", "w-3.5 h-3.5")}</button>
            </form>
          </div>
        </div>
      </div>`;
    return;
  }

  const team = c.team;
  const members = c.members || [];
  const pushedToday = members.filter((m) => m.pushed).length;
  const quorum = Math.max(1, Math.ceil(members.length * 0.6));

  container.innerHTML = `
    <div class="space-y-5">
      <div class="bg-white rounded-2xl border border-gray-200 p-6 shadow-sm">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div class="flex items-center gap-2">
              <h1 class="text-2xl font-black text-charcoal">${escapeHtml(team.name)}</h1>
              <span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold ${team.status === "active" ? "bg-limeu-soft text-limeu-dark" : "bg-red-100 text-red-700"}">${team.status === "active" ? "Active" : "Ended"}</span>
            </div>
            <p class="text-xs text-muted mt-1">GitHub: ${escapeHtml(team.repo_full_name)}</p>
          </div>
          <div class="flex items-center gap-2">
            <div class="px-3 py-2 rounded-xl bg-canvas border border-gray-200">
              <div class="text-[10px] uppercase font-bold text-muted">Invite code</div>
              <div class="font-mono font-black text-charcoal tracking-widest">${escapeHtml(team.invite_code)}</div>
            </div>
            <button type="button" onclick="copyInviteCode('${team.invite_code}')" class="px-3 py-2 rounded-xl bg-charcoal text-white text-xs font-semibold">Copy</button>
          </div>
        </div>
      </div>

      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div class="bg-white rounded-2xl border border-gray-200 p-4"><div class="text-2xl font-black text-charcoal">${team.streak_days}</div><div class="text-xs text-muted">Current Streak</div></div>
        <div class="bg-white rounded-2xl border border-gray-200 p-4"><div class="text-2xl font-black text-limeu-dark">${team.best_streak}</div><div class="text-xs text-muted">Best Streak</div></div>
        <div class="bg-white rounded-2xl border border-gray-200 p-4"><div class="text-2xl font-black text-charcoal">${team.streak_saves}</div><div class="text-xs text-muted">Streak Saves Left</div></div>
        <div class="bg-white rounded-2xl border border-gray-200 p-4"><div class="text-2xl font-black text-charcoal">${pushedToday}/${members.length}</div><div class="text-xs text-muted">Pushed Today (quorum ${quorum})</div></div>
      </div>

      <div class="bg-white rounded-2xl border border-gray-200 p-5">
        <div class="flex items-center justify-between mb-3">
          <h2 class="font-bold text-sm text-charcoal">Today's Team</h2>
          <button type="button" onclick="refreshChallenge()" class="text-xs font-semibold text-limeu-dark">Refresh</button>
        </div>
        <div class="space-y-2">
          ${members.length ? members.map((m) => `
            <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-canvas border border-gray-200">
              <div class="flex items-center gap-2 min-w-0">
                <div class="w-8 h-8 rounded-full bg-charcoal text-limeu font-bold text-[11px] flex items-center justify-center shrink-0">${escapeHtml(API.initialsOf(m.name))}</div>
                <div class="min-w-0">
                  <div class="text-xs font-bold text-charcoal truncate">${escapeHtml(m.name)}</div>
                  <div class="text-[11px] text-muted truncate">@${escapeHtml(m.githubLogin || "github")}</div>
                </div>
              </div>
              <span class="px-2.5 py-1 rounded-full text-[11px] font-bold shrink-0 ${m.pushed ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}">${m.pushed ? `Pushed ${icon("check", "w-3 h-3 inline")}` : "Not yet"}</span>
            </div>`).join("") : '<div class="text-xs text-muted">No members yet.</div>'}
        </div>
      </div>

      <div class="bg-white rounded-2xl border border-gray-200 p-5">
        <h2 class="font-bold text-sm text-charcoal mb-3">Recent Activity</h2>
        <div class="space-y-2">
          ${c.events.length ? c.events.map((ev) => `
            <div class="text-xs p-2.5 rounded-xl bg-canvas border border-gray-200">
              <span class="font-bold text-charcoal">${escapeHtml(String(ev.type || "").replace(/_/g, " "))}</span> — ${escapeHtml(ev.message)} <span class="text-muted">${escapeHtml(API.formatTime(ev.created_at))}</span>
            </div>`).join("") : '<div class="text-xs text-muted">No activity yet.</div>'}
        </div>
        </div>
      </div>`;
    setTimeout(() => { renderFocusPresence(active); renderAvailability(active); }, 40);
  }

async function connectGitHub() {
  try {
    const { error } = await window.sb.auth.signInWithOAuth({
      provider: "github",
      options: { redirectTo: window.location.origin }
    });
    if (error) throw error;
  } catch (err) {
    toastError(err);
  }
}

async function connectWithToken(e) {
  e.preventDefault();
  const token = (document.getElementById("ghToken") || {}).value.trim();
  if (!token) return;

  const btn = e.target.querySelector('button[type="submit"]');
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Verifying…";
  }

  try {
    const res = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${token}`,
        "User-Agent": "CollabU",
        Accept: "application/vnd.github+json"
      }
    });
    if (!res.ok) throw new Error("GitHub token is invalid or expired");

    const user = await res.json();
    await API.storeGithubConnection(state.user.id, {
      githubId: user.id,
      githubLogin: user.login,
      avatarUrl: user.avatar_url,
      accessToken: token,
      tokenScope: "personal-access-token"
    });

    await loadChallenge();
    showToast("GitHub connected as @" + user.login);
  } catch (err) {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Connect with Token";
    }
    toastError(err);
  }
}

async function createChallengeTeam(e) {
  e.preventDefault();
  const name = (document.getElementById("challengeName") || {}).value.trim();
  const repo = (document.getElementById("challengeRepo") || {}).value.trim();
  if (!name || !repo) return;
  try {
    await API.createChallengeTeam(name, repo);
    await loadChallenge();
    showToast("Team created! Share the invite code.");
  } catch (err) {
    toastError(err);
  }
}

async function joinChallengeTeam(e) {
  e.preventDefault();
  const code = (document.getElementById("challengeCode") || {}).value.trim();
  if (!code) return;
  try {
    await API.joinChallengeTeam(code);
    await loadChallenge();
    showToast("Joined the challenge!");
  } catch (err) {
    toastError(err);
  }
}

async function leaveChallengeTeam() {
  if (!state.challenge.team) return;
  try {
    await API.leaveChallengeTeam(state.challenge.team.id);
    state.challenge = {
      loading: false,
      loaded: true,
      connection: state.challenge.connection,
      team: null,
      members: [],
      days: [],
      events: []
    };
    renderChallenges();
    showToast("Left the challenge");
  } catch (err) {
    toastError(err);
  }
}

async function refreshChallenge() {
  await loadChallenge();
}

async function copyInviteCode(code) {
  try {
    await navigator.clipboard.writeText(code);
    showToast("Invite code copied");
  } catch (_) {
    showToast("Invite code: " + code);
  }
}

/* --------------------------------------------------------------- AI helpers */

async function aiCoachPitch(projId) {
  const pitch = (document.getElementById("applyPitch") || {}).value.trim();
  const project = state.projects.find((p) => p.id === projId);
  if (!pitch) {
    showToast("Write your pitch first");
    return;
  }

  const result = document.getElementById("pitchCoachResult");
  if (result) {
    result.classList.remove("hidden");
    result.textContent = "Thinking…";
  }

  try {
    const text = await AI.coachPitch(pitch, project);
    if (result) result.textContent = text;
  } catch (err) {
    if (result) result.textContent = "AI unavailable. Please try again later.";
    toastError(err);
  }
}

async function aiValidateIdea() {
  const idea = {
    title: (document.getElementById("newTitle") || {}).value.trim(),
    tagline: (document.getElementById("newTagline") || {}).value.trim(),
    description: (document.getElementById("newDesc") || {}).value.trim(),
    category: (document.getElementById("newCat") || {}).value,
    skills: ((document.getElementById("newSkills") || {}).value || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    neededRoles: ((document.getElementById("newRoles") || {}).value || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  };

  if (!idea.title || !idea.description) {
    showToast("Add a title and description first");
    return;
  }

  const result = document.getElementById("ideaCoachResult");
  if (result) {
    result.classList.remove("hidden");
    result.textContent = "Thinking…";
  }

  try {
    const text = await AI.validateIdea(idea);
    if (result) result.textContent = text;
  } catch (err) {
    if (result) result.textContent = "AI unavailable. Please try again later.";
    toastError(err);
  }
}

async function aiSummarizeChat(projId) {
  const project = state.projects.find((p) => p.id === projId);
  if (!project || !project.messages || !project.messages.length) {
    showToast("No messages to summarize yet");
    return;
  }

  try {
    const text = await AI.summarizeChat(project.messages);
    openModal(`
      <div class="flex items-center justify-between mb-3">
        <h2 class="text-lg font-black text-charcoal">AI Standup Summary</h2>
        <button type="button" onclick="closeModal()" class="p-1.5 rounded-full hover:bg-canvas text-muted">${icon("close", "w-4 h-4")}</button>
      </div>
      <div class="text-sm text-charcoal whitespace-pre-line">${escapeHtml(text)}</div>
      <p class="text-[11px] text-muted mt-3">Generated by a free AI model. Review before acting.</p>
    `);
  } catch (err) {
    toastError(err);
  }
}

async function aiSummarizeProject(projId) {
  const project = state.projects.find((p) => p.id === projId);
  if (!project) return;

  const result = document.getElementById("projectAiSummary");
  if (result) {
    result.classList.remove("hidden");
    result.textContent = "Thinking…";
  }

  try {
    const text = await AI.summarizeProject(project);
    if (result) result.textContent = text;
  } catch (err) {
    if (result) result.textContent = "AI unavailable. Please try again later.";
    toastError(err);
  }
}

function setValue(id, value) {
  const el = document.getElementById(id);
  if (!el || document.activeElement === el) return;
  el.value = value == null ? "" : value;
}

function setChecked(id, value) {
  const el = document.getElementById(id);
  if (el) el.checked = !!value;
}

function renderConnectionsPage() {
  const el = document.getElementById("connectionsPage");
  if (!el) return;

  const conns = state.connections || [];
  const incoming = conns.filter((c) => c.direction === "incoming" && c.status === "pending");
  const outgoing = conns.filter((c) => c.direction === "outgoing" && c.status === "pending");
  const accepted = conns.filter((c) => c.status === "accepted");

  const row = (c, actions) => `
    <div class="p-4 rounded-2xl bg-white border border-gray-200 flex items-center justify-between gap-3">
      <div class="flex items-center gap-3 min-w-0">
        <div class="w-10 h-10 rounded-full bg-charcoal text-limeu font-black text-xs flex items-center justify-center shrink-0">${escapeHtml(c.initials || "ST")}</div>
        <div class="min-w-0">
          <div class="text-sm font-bold text-charcoal truncate">${escapeHtml(c.name)}</div>
          <div class="text-[11px] text-muted truncate">${escapeHtml(c.college || "")}${c.direction === "incoming" ? " • incoming" : " • outgoing"}</div>
        </div>
      </div>
      <div class="flex items-center gap-2 shrink-0">${actions}</div>
    </div>`;

  const section = (title, list, render) => `
    <div class="bg-white rounded-2xl border border-gray-200 p-5">
      <div class="flex items-center justify-between mb-3">
        <h2 class="font-bold text-sm text-charcoal">${title}</h2>
        <span class="text-xs text-muted">${list.length}</span>
      </div>
      <div class="space-y-2">${list.length ? list.map(render).join("") : '<div class="text-xs text-muted py-3 text-center">Nothing here yet.</div>'}</div>
    </div>`;

  el.innerHTML = `
    <div class="mb-6">
      <h1 class="text-3xl font-black tracking-tight text-charcoal">Connections</h1>
      <p class="text-sm text-muted mt-1">Manage incoming requests, outgoing invites, and your builder network.</p>
    </div>
    <div class="grid grid-cols-3 gap-3 mb-6">
      <div class="bg-white rounded-2xl border border-gray-200 p-4"><div class="text-2xl font-black text-charcoal">${incoming.length}</div><div class="text-xs text-muted">Incoming</div></div>
      <div class="bg-white rounded-2xl border border-gray-200 p-4"><div class="text-2xl font-black text-charcoal">${outgoing.length}</div><div class="text-xs text-muted">Outgoing</div></div>
      <div class="bg-white rounded-2xl border border-gray-200 p-4"><div class="text-2xl font-black text-limeu-dark">${accepted.length}</div><div class="text-xs text-muted">Connected</div></div>
    </div>
    <div class="space-y-5">
      ${section(
        "Incoming Requests",
        incoming,
        (c) =>
          row(
            c,
            `<button type="button" onclick="acceptConnectionRequest('${c.id}')" class="px-3 py-1.5 rounded-lg bg-charcoal text-white text-[11px] font-semibold">Accept</button>
             <button type="button" onclick="declineConnectionRequest('${c.id}')" class="px-3 py-1.5 rounded-lg bg-white border border-gray-300 text-[11px] font-semibold">Decline</button>`
          )
      )}
      ${section(
        "Outgoing Requests",
        outgoing,
        (c) =>
          row(
            c,
            `<span class="text-[11px] font-semibold text-amber-700">Pending</span>
             <button type="button" onclick="cancelConnectionRequest('${c.id}')" class="px-3 py-1.5 rounded-lg bg-white border border-gray-300 text-[11px] font-semibold">Cancel</button>`
          )
      )}
      ${section(
        "Connected",
        accepted,
        (c) =>
          row(
            c,
            `<button type="button" onclick="openStudentModal('${c.userId}')" class="px-3 py-1.5 rounded-lg bg-charcoal text-white text-[11px] font-semibold">View</button>
             <button type="button" onclick="removeConnection('${c.id}')" class="px-3 py-1.5 rounded-lg bg-white border border-gray-300 text-[11px] font-semibold">Remove</button>`
          )
      )}
    </div>`;
}

function renderDashboard() {
  if (!state.user) return;
  const u = state.user;

  const navAvatar = document.getElementById("navAvatar");
  if (navAvatar) {
    navAvatar.textContent = u.avatarUrl ? "" : u.initials;
    if (navAvatar.style) {
      navAvatar.style.backgroundImage = u.avatarUrl ? `url("${u.avatarUrl}")` : "";
      navAvatar.style.backgroundSize = "cover";
      navAvatar.style.backgroundPosition = "center";
    }
  }
  const navName = document.getElementById("navUserName");
  if (navName) {
    const parts = u.name.split(" ");
    navName.textContent = parts[0] + (parts[1] ? " " + parts[1][0] + "." : "");
  }

  const activeCount = myProjects().length;
  const completedProjects = state.projects.filter((p) => p.completed).length;
  const completedEvents = state.events.filter((e) => e.completed).length;
  const collabScore = computeCollabScore(u);
  const stats = document.getElementById("dashStats");
  if (stats) {
    stats.innerHTML = `
      <div class="bg-white rounded-2xl border border-gray-200 p-5"><div class="text-2xl font-black text-charcoal">${activeCount}</div><div class="text-xs text-muted mt-0.5">Active Teams</div></div>
      <div class="bg-white rounded-2xl border border-gray-200 p-5"><div class="text-2xl font-black text-charcoal">${state.applications.length}</div><div class="text-xs text-muted mt-0.5">Applications Tracked</div></div>
      <div class="bg-white rounded-2xl border border-gray-200 p-5"><div class="text-2xl font-black text-limeu-dark">${completedProjects}</div><div class="text-xs text-muted mt-0.5">Completed Projects</div></div>
      <div class="bg-white rounded-2xl border border-gray-200 p-5"><div class="text-2xl font-black text-limeu-dark">${completedEvents}</div><div class="text-xs text-muted mt-0.5">Completed Events</div></div>
      <div class="bg-white rounded-2xl border border-gray-200 p-5"><div class="text-2xl font-black text-charcoal">${state.savedIds.length}</div><div class="text-xs text-muted mt-0.5">Saved Ideas</div></div>
      <div class="bg-white rounded-2xl border border-gray-200 p-5"><div class="text-2xl font-black text-charcoal">${u.skills.length}</div><div class="text-xs text-muted mt-0.5">Verified Skills</div></div>
      <div class="bg-white rounded-2xl border border-gray-200 p-5"><div class="text-2xl font-black text-limeu-dark">${collabScore}</div><div class="text-xs text-muted mt-0.5">Collab Score</div></div>
      <div class="bg-white rounded-2xl border border-limeu/40 p-5"><div id="verifiedCount" class="text-2xl font-black text-limeu-dark">0</div><div class="text-xs text-muted mt-0.5 inline-flex items-center gap-1">${icon("check", "w-3 h-3")} Verified Contributions</div></div>`;
    renderVerifiedPassport(state.user.id).then((count) => {
      const el = document.getElementById("verifiedCount");
      if (el) el.textContent = count;
    });

    const trustCard = document.getElementById("trustScoreCard");
    if (trustCard) {
      gatherUserStats(state.user.id).then((s) => {
        const tier = trustTier(s.trustScore);
        const circ = 2 * Math.PI * 30;
        const offset = circ - (s.trustScore / 100) * circ;
        trustCard.innerHTML = `
          <div class="bg-white rounded-2xl border border-gray-200 p-5 flex items-center gap-4">
            <div class="relative w-20 h-20 shrink-0">
              <svg class="w-20 h-20 -rotate-90" viewBox="0 0 72 72">
                <circle cx="36" cy="36" r="30" fill="none" stroke="#e5e7eb" stroke-width="7" />
                <circle class="trust-ring" cx="36" cy="36" r="30" fill="none" stroke="${tier.ring}" stroke-width="7" stroke-linecap="round" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}" />
              </svg>
              <div class="absolute inset-0 flex items-center justify-center text-lg font-black text-charcoal">${s.trustScore}</div>
            </div>
            <div>
              <div class="text-[10px] font-bold uppercase tracking-wider text-muted">Trust Score</div>
              <span class="inline-block mt-1 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold ${tier.color}">${tier.name}</span>
            </div>
          </div>`;
      });
    }

    const badgesEl = document.getElementById("badgesRow");
    if (badgesEl) {
      gatherUserStats(state.user.id).then((s) => {
        const owned = new Set((s.badges || []).map((b) => b.badge_key));
        badgesEl.innerHTML = BADGE_DEFS.map((def) => {
          const has = owned.has(def.key);
          return `
            <div class="badge-chip ${has ? "" : "badge-locked"} bg-white rounded-2xl border border-gray-200 p-3 flex flex-col items-center text-center" title="${escapeHtml(def.desc)}">
              <div class="mb-1 text-limeu-dark">${icon(def.icon, "w-7 h-7")}</div>
              <div class="text-[10px] font-bold text-charcoal leading-tight">${escapeHtml(def.name)}</div>
              <div class="text-[9px] text-muted mt-0.5">${has ? "Unlocked" : "Locked"}</div>
            </div>`;
        }).join("");
        checkAndAwardBadges();
      });
    }
  }

  setValue("profName", u.name);
  setValue("profCollege", u.college);
  setValue("profDept", u.department);
  setValue("profSem", u.semester);
  setValue("profRole", u.role);
  setValue("profAvailability", u.availability);
  setValue("profWorkStyle", u.workStyle);
  setValue("profWorkHours", u.workHours);
  setValue("profLeadership", u.leadership);
  setValue("profSkills", (u.skills || []).join(", "));
  setValue("profInterests", (u.interests || []).join(", "));
  setValue("profAchievements", u.achievements);
  setValue("profBio", u.bio);
  setChecked("profCrossInvite", u.allowCrossCollege);
  setChecked("profShowEdu", u.showEduPublic);

  const preview = document.getElementById("profAvatarPreview");
  if (preview) {
    preview.textContent = u.avatarUrl ? "" : u.initials;
    if (preview.style) {
      preview.style.backgroundImage = u.avatarUrl ? `url("${u.avatarUrl}")` : "";
    }
  }

  const form = document.getElementById("profileForm");
  if (form && !document.getElementById("signOutBtn")) {
    const wrap = document.createElement("div");
    wrap.className = "flex items-center gap-3 pt-1";
    wrap.innerHTML =
      '<button type="button" id="signOutBtn" onclick="signOutApp()" class="px-5 py-2.5 rounded-full border border-gray-300 text-xs font-semibold text-muted hover:text-red-600 hover:border-red-300">Sign out</button>';
    form.appendChild(wrap);
  }

  const appsList = document.getElementById("myApplicationsList");
  if (appsList) {
    appsList.innerHTML = state.applications.length
      ? state.applications
          .map(
            (a) => `
        <div class="p-3 rounded-xl bg-canvas border border-gray-200 flex items-center justify-between text-xs">
          <div>
            <div class="font-bold text-charcoal">${escapeHtml(a.projectTitle)}</div>
            <div class="text-muted">Role: ${escapeHtml(a.role)} • ${escapeHtml(a.date)}</div>
          </div>
          <span class="px-2.5 py-1 rounded-full font-bold ${a.status === "Accepted" ? "bg-emerald-100 text-emerald-800" : a.status === "Rejected" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-800"}">${escapeHtml(a.status)}</span>
        </div>`
          )
          .join("")
      : '<div class="text-xs text-muted">No applications submitted yet.</div>';
  }

  const savedList = document.getElementById("mySavedList");
  if (savedList) {
    const savedProjects = state.projects.filter((p) => state.savedIds.includes(p.id));
    savedList.innerHTML = savedProjects.length
      ? savedProjects
          .map(
            (p) => `
        <div class="p-3 rounded-xl bg-canvas border border-gray-200 flex items-center justify-between text-xs">
          <div>
            <div class="font-bold text-charcoal">${escapeHtml(p.title)}</div>
            <div class="text-muted">${escapeHtml(p.college)} • ${escapeHtml(p.category)}</div>
          </div>
          <button type="button" onclick="openProjectModal('${p.id}')" class="font-bold text-limeu-dark hover:underline inline-flex items-center gap-1">Open ${icon("arrowRight", "w-3.5 h-3.5")}</button>
        </div>`
          )
          .join("")
      : '<div class="text-xs text-muted">No saved opportunities yet.</div>';
  }

  const blocked = state.blockedUsers || [];
  const blockedList = document.getElementById("blockedUsersList");
  if (blockedList) {
    blockedList.innerHTML = blocked.length
      ? blocked
          .map(
            (bu) => `
        <div class="p-3 rounded-xl bg-canvas border border-gray-200 flex items-center justify-between text-xs">
          <div class="min-w-0">
            <div class="font-bold text-charcoal truncate">${escapeHtml(bu.name)}</div>
            <div class="text-muted truncate">${escapeHtml(bu.college || "")}</div>
          </div>
          <button type="button" onclick="unblockUser('${bu.id}')" class="text-xs font-semibold text-limeu-dark shrink-0">Unblock</button>
        </div>`
          )
          .join("")
      : '<div class="text-xs text-muted">No blocked users.</div>';
  }

  renderConnections();
  renderLeaderboard();
}

async function saveUserProfile(e) {
  e.preventDefault();
  const name = (document.getElementById("profName") || {}).value.trim();
  if (!name) return;

  const patch = {
    name,
    college: (document.getElementById("profCollege") || {}).value.trim(),
    department: (document.getElementById("profDept") || {}).value.trim(),
    semester: (document.getElementById("profSem") || {}).value.trim(),
    role: (document.getElementById("profRole") || {}).value || "Student",
    availability: (document.getElementById("profAvailability") || {}).value || "Open to Collaborate",
    work_style: (document.getElementById("profWorkStyle") || {}).value || "",
    work_hours: (document.getElementById("profWorkHours") || {}).value || "",
    leadership_style: (document.getElementById("profLeadership") || {}).value || "",
    skills: ((document.getElementById("profSkills") || {}).value || "").split(",").map((s) => s.trim()).filter(Boolean),
    interests: ((document.getElementById("profInterests") || {}).value || "").split(",").map((s) => s.trim()).filter(Boolean),
    achievements: (document.getElementById("profAchievements") || {}).value.trim(),
    bio: (document.getElementById("profBio") || {}).value.trim(),
    allow_cross_college: !!(document.getElementById("profCrossInvite") || {}).checked,
    show_edu_public: !!(document.getElementById("profShowEdu") || {}).checked
  };

  try {
    const updated = await API.updateProfile(state.user.id, patch);
    state.user = shapeUser(updated);
    renderDashboard();
    scheduleRefresh();
    showToast("Profile & Smart Match preferences updated!");
  } catch (err) {
    toastError(err);
  }
}

async function handleAvatarChange(e) {
  const file = e.target.files && e.target.files[0];
  if (!file || !state.user) return;
  if (!file.type || !file.type.startsWith("image/")) {
    showToast("Please choose an image file");
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    showToast("Image must be smaller than 5 MB");
    return;
  }

  // Instant local preview before upload.
  const preview = document.getElementById("profAvatarPreview");
  if (preview) {
    const reader = new FileReader();
    reader.onload = () => {
      preview.textContent = "";
      preview.style.backgroundImage = `url("${reader.result}")`;
      preview.style.backgroundSize = "cover";
      preview.style.backgroundPosition = "center";
    };
    reader.readAsDataURL(file);
  }

  try {
    const url = await API.uploadAvatar(state.user.id, file);
    const updated = await API.updateProfile(state.user.id, { avatar_url: url });
    state.user = shapeUser(updated);
    renderDashboard();
    showToast("Profile photo updated");
  } catch (err) {
    toastError(err);
  }
}

/* ------------------------------------------------------------------ modals */

function openModal(html) {
  const content = document.getElementById("modalContent");
  const backdrop = document.getElementById("modalBackdrop");
  if (!content || !backdrop) return;
  content.innerHTML = html;
  backdrop.classList.remove("hidden");
}

function closeModal() {
  const backdrop = document.getElementById("modalBackdrop");
  if (backdrop) backdrop.classList.add("hidden");
}

function openPostIdeaModal() {
  openModal(`
    <div class="flex items-center justify-between mb-5">
      <h2 class="text-xl font-black text-charcoal">Post a New Project Idea</h2>
      <button type="button" onclick="closeModal()" class="p-1.5 rounded-full hover:bg-canvas text-muted">${icon("close", "w-4 h-4")}</button>
    </div>
    <form onsubmit="submitNewIdea(event)" class="space-y-4 text-sm">
      <div>
        <label class="block text-xs font-bold uppercase text-muted mb-1">Project Title</label>
        <input id="newTitle" type="text" required placeholder="e.g. CampusGPT Study Buddy" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200" />
      </div>
      <div>
        <label class="block text-xs font-bold uppercase text-muted mb-1">One-Line Tagline</label>
        <input id="newTagline" type="text" required placeholder="e.g. Collaborative flashcard & quiz generator for exam prep" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200" />
      </div>
      <div class="grid sm:grid-cols-2 gap-3">
        <div>
          <label class="block text-xs font-bold uppercase text-muted mb-1">Category</label>
          <select id="newCat" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200">
            <option>AI & ML</option><option>Web Dev</option><option>Mobile & App</option><option>Robotics & HW</option>
            <option>Design & UI</option><option>Startups</option><option>Academic Research</option><option>Gaming & AR</option>
          </select>
        </div>
        <div>
          <label class="block text-xs font-bold uppercase text-muted mb-1">Project Type</label>
          <select id="newType" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200">
            <option>Startup</option><option>Hackathon</option><option>Research Paper</option><option>Open Source</option><option>Creative Experiment</option>
          </select>
        </div>
      </div>
      <div class="grid sm:grid-cols-2 gap-3">
        <div>
          <label class="block text-xs font-bold uppercase text-muted mb-1">Required Skills (comma-separated)</label>
          <input id="newSkills" type="text" required placeholder="React, Python, Figma" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200" />
        </div>
        <div>
          <label class="block text-xs font-bold uppercase text-muted mb-1">Needed Roles (comma-separated)</label>
          <input id="newRoles" type="text" required placeholder="Frontend Dev, UI Designer" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200" />
        </div>
      </div>
<div>
        <div class="flex items-center justify-between mb-1">
          <label class="block text-xs font-bold uppercase text-muted">Detailed Description</label>
          <button type="button" onclick="aiValidateIdea()" class="text-[11px] font-bold text-limeu-dark">AI Idea Check</button>
        </div>
        <textarea id="newDesc" rows="3" required placeholder="Explain what you want to build and the impact..." class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200"></textarea>
        <div id="ideaCoachResult" class="hidden mt-2 text-xs p-3 rounded-xl bg-limeu-soft/50 border border-limeu/30 text-charcoal whitespace-pre-line"></div>
      </div>
      <label class="inline-flex items-center gap-2 text-xs font-semibold text-charcoal">
        <input id="newCross" type="checkbox" checked class="accent-charcoal" />
        <span>Open to cross-college collaborators</span>
      </label>
      <div class="flex justify-end gap-2 pt-2">
        <button type="button" onclick="closeModal()" class="px-5 py-2.5 rounded-full border border-gray-300 text-xs font-semibold">Cancel</button>
        <button type="submit" class="px-6 py-2.5 rounded-full bg-charcoal text-white text-xs font-semibold hover:bg-neutral-800 inline-flex items-center gap-1">Publish Idea & Create Workspace ${icon("arrowRight", "w-3.5 h-3.5")}</button>
      </div>
    </form>`);
}

async function submitNewIdea(e) {
  e.preventDefault();
  const title = ((document.getElementById("newTitle") || {}).value || "").trim();
  if (!title) return;

  const input = {
    num: String(state.projects.length + 1).padStart(2, "0"),
    title,
    tagline: (document.getElementById("newTagline") || {}).value.trim(),
    description: (document.getElementById("newDesc") || {}).value.trim(),
    category: (document.getElementById("newCat") || {}).value,
    type: (document.getElementById("newType") || {}).value,
    commitment: "Part-time (5-10h/wk)",
    college: state.user.college,
    crossCollege: !!(document.getElementById("newCross") || {}).checked,
    skills: ((document.getElementById("newSkills") || {}).value || "").split(",").map((s) => s.trim()).filter(Boolean),
    neededRoles: ((document.getElementById("newRoles") || {}).value || "").split(",").map((s) => s.trim()).filter(Boolean),
    teamSize: 4
  };

  try {
    const created = await API.createProject(input, state.user.id);
    state.activeWorkspaceId = created.id;
    await refreshAll();
    closeModal();
    navigateTo("explore");
    showToast('"' + title + '" is now live in the Marketplace!');
  } catch (err) {
    toastError(err);
  }
}

function openProjectModal(projId) {
  const p = state.projects.find((x) => x.id === projId);
  if (!p) return;
  const isMember = (p.memberIds || []).includes(state.user.id) || p.creatorId === state.user.id;

  openModal(`
    <div class="flex items-start justify-between gap-4 mb-4">
      <div>
        <span class="px-2.5 py-0.5 rounded-full bg-limeu-soft text-limeu-dark text-[11px] font-bold">${escapeHtml(p.category)} • ${escapeHtml(p.type)}</span>
        <h2 class="text-2xl font-black text-charcoal mt-1.5">${escapeHtml(p.title)}</h2>
        <p class="text-xs text-muted mt-0.5">Led by ${escapeHtml(p.creatorName)} (${escapeHtml(p.college)})</p>
      </div>
      <button type="button" onclick="closeModal()" class="p-1.5 rounded-full hover:bg-canvas text-muted">${icon("close", "w-4 h-4")}</button>
    </div>
    <div class="flex items-center justify-between mb-1">
      <span class="text-xs font-bold text-muted uppercase">About the project</span>
      <button type="button" onclick="aiSummarizeProject('${p.id}')" class="text-[11px] font-bold text-limeu-dark">AI Summary</button>
    </div>
    <p class="text-sm text-charcoal leading-relaxed mb-2">${escapeHtml(p.description)}</p>
    <div id="projectAiSummary" class="hidden mb-4 text-xs p-3 rounded-xl bg-limeu-soft/50 border border-limeu/30 text-charcoal whitespace-pre-line"></div>
    ${p.completed ? `<button type="button" onclick="openImpactReport('${p.id}')" class="w-full py-2.5 rounded-xl bg-limeu-soft text-charcoal text-xs font-semibold mb-3">View Impact Report</button>` : ""}
    <div class="grid sm:grid-cols-2 gap-3 mb-5 text-xs">
      <div class="p-3 rounded-xl bg-canvas border border-gray-200"><span class="font-bold block text-charcoal mb-1">Skills Needed</span>${p.skills.map((s) => escapeHtml(s)).join(", ")}</div>
      <div class="p-3 rounded-xl bg-canvas border border-gray-200"><span class="font-bold block text-charcoal mb-1">Open Roles (${p.members.length}/${p.teamSize} filled)</span>${p.neededRoles.map((r) => escapeHtml(r)).join(", ")}</div>
    </div>
    <div class="flex flex-wrap gap-2 mb-5">
      <button type="button" onclick="voteIdea('${p.id}')" class="flex-1 py-2.5 rounded-xl bg-limeu-soft text-charcoal text-xs font-bold inline-flex items-center justify-center gap-1.5">${icon("arrowUpRight", "w-4 h-4")} Upvote Idea</button>
      <button type="button" onclick="shareProject('${p.id}')" class="flex-1 py-2.5 rounded-xl bg-canvas border border-gray-200 text-charcoal text-xs font-bold inline-flex items-center justify-center gap-1.5">${icon("link", "w-4 h-4")} Share + QR</button>
    </div>
    <div class="mb-5">
      <div class="flex items-center justify-between mb-2">
        <span class="text-xs font-bold text-muted uppercase">Skill Gap Radar</span>
        <button type="button" onclick="generatePitchDeck('${p.id}')" class="text-[11px] font-bold text-limeu-dark inline-flex items-center gap-1">${icon("download", "w-3.5 h-3.5")} Download Pitch Deck</button>
      </div>
      <div class="bg-canvas rounded-xl border border-gray-200 p-3" style="height:240px"><canvas id="skillGapRadar"></canvas></div>
    </div>
    ${isMember ? `
      <button type="button" onclick="closeModal(); selectWorkspace('${p.id}'); navigateTo('workspaces')" class="w-full py-3 rounded-full bg-charcoal text-white text-sm font-semibold">Open Project Workspace ${icon("arrowRight","w-3.5 h-3.5")}</button>
    ` : `
      <form onsubmit="submitApplication(event, '${p.id}')" class="space-y-3 pt-3 border-t border-gray-100">
        <div class="font-bold text-sm text-charcoal">Request to Join Team</div>
        <select id="applyRole" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200 text-sm">
          ${p.neededRoles.map((r) => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join("")}
        </select>
        <div class="flex items-center justify-between">
          <label class="text-xs font-bold text-muted uppercase">Your pitch</label>
          <button type="button" onclick="aiCoachPitch('${p.id}')" class="text-[11px] font-bold text-limeu-dark">AI Pitch Coach</button>
        </div>
        <textarea id="applyPitch" rows="2" required placeholder="Briefly share why you'd be a great fit..." class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200 text-sm"></textarea>
        <div id="pitchCoachResult" class="hidden text-xs p-3 rounded-xl bg-limeu-soft/50 border border-limeu/30 text-charcoal whitespace-pre-line"></div>
        <button type="submit" class="w-full py-3 rounded-full bg-charcoal hover:bg-neutral-800 text-white text-sm font-semibold">Send Collaboration Request ${icon("arrowRight","w-3.5 h-3.5")}</button>
      </form>
    `}
    <div class="flex items-center justify-between gap-2 pt-2">
      ${p.creatorId === state.user.id
        ? `<button type="button" onclick="deleteProject('${p.id}')" class="text-xs font-semibold text-red-600 hover:underline">Delete Project</button>`
        : `<span></span><button type="button" onclick="openReportModal('project', '${p.id}', '${escapeHtml(p.title)}')" class="text-xs font-semibold text-muted hover:text-red-600">Report</button>`}
    </div>
  `);
  setTimeout(() => renderSkillGapRadar(p), 60);
}

async function submitApplication(e, projId) {
  e.preventDefault();
  const p = state.projects.find((x) => x.id === projId);
  if (!p) return;
  const role = (document.getElementById("applyRole") || {}).value || "Member";
  const pitch = ((document.getElementById("applyPitch") || {}).value || "").trim();

  try {
    await API.createApplication(projId, state.user.id, role, pitch);
    await refreshAll();
    closeModal();
    showToast("Collaboration request sent to " + p.title + "!");
  } catch (err) {
    if (err && err.code === "23505") {
      showToast("You already applied to this project.");
      closeModal();
      return;
    }
    toastError(err);
  }
}

async function openStudentModal(stuId) {
  let s = state.students.find((x) => x.id === stuId);
  if (!s) {
    try {
      const p = await API.getProfileById(stuId);
      if (!p) return;
      s = shapeStudent(p, state.projects);
    } catch (_) {
      return;
    }
  }
  if (!s) return;

  const myOwned = state.projects.filter((p) => p.creatorId === state.user.id);
  const avatar = s.avatarUrl
    ? `<img src="${s.avatarUrl}" alt="${escapeHtml(s.name)}" class="w-14 h-14 rounded-full object-cover ring-2 ring-limeu/50" />`
    : `<div class="w-14 h-14 rounded-full bg-charcoal text-limeu font-black flex items-center justify-center">${escapeHtml(s.initials)}</div>`;

  openModal(`
    <div class="animate-in">
      <div class="flex items-start justify-between mb-4">
        <div class="flex items-center gap-3">
          ${avatar}
          <div>
            <h2 class="text-xl font-black text-charcoal">${escapeHtml(s.name)} ${s.verified ? `<span class="text-emerald-600 text-sm inline-flex items-center gap-1">${icon("check", "w-4 h-4")} Verified</span>` : ""}</h2>
            <p class="text-xs text-muted">${escapeHtml(s.college)}${s.dept ? " • " + escapeHtml(s.dept) : ""}${s.sem ? " (" + escapeHtml(s.sem) + ")" : ""}</p>
          </div>
        </div>
        <button type="button" onclick="closeModal()" class="p-1.5 rounded-full hover:bg-canvas text-muted">${icon("close", "w-4 h-4")}</button>
      </div>

      <div class="grid grid-cols-2 gap-2 mb-4">
        <div class="p-3 rounded-xl bg-canvas border border-gray-200"><div class="text-lg font-black text-charcoal">${s.projectsCount || 0}</div><div class="text-[11px] text-muted">Projects</div></div>
        <div class="p-3 rounded-xl bg-canvas border border-gray-200"><div class="text-lg font-black text-limeu-dark">${s.skills.length}</div><div class="text-[11px] text-muted">Skills</div></div>
      </div>

      <p class="text-sm text-charcoal mb-3">${escapeHtml(s.bio)}</p>
      <div class="p-3 rounded-xl bg-limeu-soft/50 text-xs font-semibold text-charcoal mb-4 inline-flex items-center gap-2">${icon("medal", "w-4 h-4")} ${escapeHtml(s.achievements)}</div>
      <div class="flex flex-wrap gap-1.5 mb-5">
        ${s.skills.map((sk) => `<span class="px-2.5 py-1 rounded-full bg-canvas border border-gray-200 text-xs font-semibold">${escapeHtml(sk)}</span>`).join("")}
      </div>

      <div class="flex gap-2 mb-4">
        <select id="endorseSkillSel" class="flex-1 px-3 py-2 rounded-xl bg-canvas border border-gray-200 text-xs">
          ${s.skills.map((sk) => `<option>${escapeHtml(sk)}</option>`).join("")}
        </select>
        <button type="button" onclick="endorseSkill('${s.id}')" class="px-3.5 py-2 rounded-xl bg-canvas border border-gray-200 text-xs font-semibold">Endorse</button>
        <button type="button" onclick="openPassport('${s.id}')" class="px-3.5 py-2 rounded-xl bg-charcoal text-white text-xs font-semibold">Passport</button>
      </div>

      <div class="pt-4 border-t border-gray-100 flex flex-col sm:flex-row gap-2 justify-between items-center">
        <div class="flex gap-2 w-full sm:w-auto">
          <select id="inviteProjSel" class="px-3 py-2 rounded-xl bg-canvas border border-gray-200 text-xs flex-1">
            ${myOwned.length ? myOwned.map((p) => `<option value="${p.id}">${escapeHtml(p.title)}</option>`).join("") : '<option value="">No projects yet</option>'}
          </select>
          <button type="button" onclick="inviteStudentToProj('${s.id}')" class="px-3.5 py-2 rounded-xl bg-charcoal text-white text-xs font-semibold">Invite</button>
          <button type="button" onclick="shareProfile('${s.id}')" class="px-3.5 py-2 rounded-xl bg-canvas border border-gray-200 text-xs font-semibold">Share</button>
        </div>
        <div class="flex gap-3 text-xs">
          <button type="button" onclick="openReportModal('user', '${s.id}', '${escapeHtml(s.name)}')" class="text-muted hover:text-red-600 font-semibold">Report</button>
          <button type="button" onclick="blockStudent('${s.id}')" class="text-muted hover:text-red-600 font-semibold">Block User</button>
        </div>
      </div>
    </div>`);
}

async function shareProfile(id) {
  const url = `${window.location.origin}/#profile/${id}`;
  try {
    if (navigator.share) {
      await navigator.share({ title: "CollabU Builder", text: "View this builder on CollabU", url });
    } else {
      await navigator.clipboard.writeText(url);
      showToast("Profile link copied");
    }
  } catch (_) {
    showToast("Profile link: " + url);
  }
}

async function inviteStudentToProj(stuId) {
  const s = state.students.find((x) => x.id === stuId);
  closeModal();
  try {
    await API.connect(state.user.id, stuId);
    showToast("Invitation sent to " + (s ? s.name : "student") + "!");
  } catch (err) {
    toastError(err);
  }
}

async function blockStudent(id) {
  const student = state.students.find((s) => s.id === id);
  try {
    await API.blockUser(state.user.id, id);
    state.blockedIds.push(id);
    closeModal();
    renderTeammates();
    showToast((student ? student.name : "User") + " has been blocked.");
  } catch (err) {
    toastError(err);
  }
}

function openOrganizeEventModal() {
  openModal(`
    <div class="flex items-center justify-between mb-4">
      <h2 class="text-xl font-black text-charcoal">Organize Hackathon or Workshop</h2>
      <button type="button" onclick="closeModal()" class="p-1.5 rounded-full hover:bg-canvas text-muted">${icon("close", "w-4 h-4")}</button>
    </div>
    <form onsubmit="submitNewEvent(event)" class="space-y-3 text-sm">
      <input id="evTitle" type="text" required placeholder="Event Title" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200" />
      <div class="grid sm:grid-cols-2 gap-3">
        <input id="evDate" type="text" required placeholder="Date (e.g. Jan 15, 2027)" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200" />
        <select id="evTag" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200">
          <option>Hackathon</option><option>Workshop</option><option>Startup Pitch</option><option>Research Seminar</option>
        </select>
      </div>
      <textarea id="evDesc" rows="2" required placeholder="What will students build or learn?" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200"></textarea>
      <button type="submit" class="w-full py-2.5 rounded-full bg-charcoal text-white font-semibold">Publish Event ${icon("arrowRight","w-3.5 h-3.5")}</button>
    </form>`);
}

async function submitNewEvent(e) {
  e.preventDefault();
  const input = {
    title: (document.getElementById("evTitle") || {}).value.trim(),
    date: (document.getElementById("evDate") || {}).value.trim(),
    tag: (document.getElementById("evTag") || {}).value,
    desc: (document.getElementById("evDesc") || {}).value.trim()
  };
  try {
    await API.createEvent(input, state.user.id);
    await refreshAll();
    closeModal();
    renderHackathons();
    showToast("Event published to community!");
  } catch (err) {
    toastError(err);
  }
}

/* ------------------------------------------------------- standout features */

function computeCollabScore(profile) {
  const u = profile || state.user;
  if (!u) return 0;
  let score = 0;
  const completed = state.projects.filter(
    (p) => p.completed && (p.creatorId === u.id || (p.memberIds || []).includes(u.id))
  ).length;
  score += Math.min(30, completed * 10);
  score += Math.min(20, (u.skills || []).length * 2);
  const accepted = (state.connections || []).filter((c) => c.status === "accepted").length;
  score += Math.min(15, accepted * 3);
  const events = (state.events || []).filter((e) => e.registered).length;
  score += Math.min(15, events * 5);
  let completeness = 0;
  if (u.name) completeness += 5;
  if (u.college) completeness += 5;
  if (u.bio) completeness += 5;
  if ((u.skills || []).length) completeness += 5;
  score += Math.min(20, completeness);
  return Math.max(0, Math.min(100, score));
}

async function openPassport(userId) {
  let p = state.students.find((s) => s.id === userId);
  if (!p) {
    try {
      const raw = await API.getProfileById(userId);
      if (!raw) return;
      p = shapeStudent(raw, state.projects);
    } catch (_) {
      return;
    }
  }
  let endorsements = {};
  try {
    endorsements = await API.listSkillEndorsements(userId);
  } catch (_) {}

  const score = computeCollabScore(p);
  const avatar = p.avatarUrl
    ? `<img src="${p.avatarUrl}" alt="${escapeHtml(p.name)}" class="w-16 h-16 rounded-full object-cover ring-2 ring-limeu/50" />`
    : `<div class="w-16 h-16 rounded-full bg-charcoal text-limeu font-black flex items-center justify-center">${escapeHtml(p.initials)}</div>`;

  openModal(`
    <div class="animate-in">
      <div class="flex items-start justify-between mb-4">
        <div class="flex items-center gap-3">
          ${avatar}
          <div>
            <h2 class="text-xl font-black text-charcoal">${escapeHtml(p.name)} ${p.verified ? '<span class="text-emerald-600 inline-flex align-middle">' + icon("checkCircle", "w-4 h-4") + '</span>' : ""}</h2>
            <p class="text-xs text-muted">${escapeHtml(p.college)} • CGCU</p>
          </div>
        </div>
        <button type="button" onclick="closeModal()" class="p-1.5 rounded-full hover:bg-canvas text-muted">${icon("close", "w-4 h-4")}</button>
      </div>
      <div class="grid grid-cols-3 gap-2 mb-4">
        <div class="p-3 rounded-xl bg-canvas border border-gray-200"><div class="text-lg font-black text-charcoal">${score}</div><div class="text-[10px] text-muted">Collab Score</div></div>
        <div class="p-3 rounded-xl bg-canvas border border-gray-200"><div class="text-lg font-black text-charcoal">${p.projectsCount || 0}</div><div class="text-[10px] text-muted">Projects</div></div>
        <div class="p-3 rounded-xl bg-canvas border border-gray-200"><div class="text-lg font-black text-limeu-dark">${(p.skills || []).length}</div><div class="text-[10px] text-muted">Skills</div></div>
      </div>
      <p class="text-sm text-charcoal mb-3">${escapeHtml(p.bio)}</p>
      <div class="flex flex-wrap gap-1.5 mb-4">
        ${(p.skills || []).map((sk) => `<span class="px-2.5 py-1 rounded-full bg-canvas border border-gray-200 text-xs font-semibold">${escapeHtml(sk)}${endorsements[sk] ? ` <span class="text-limeu-dark">+${endorsements[sk]}</span>` : ""}</span>`).join("")}
      </div>
      <div class="flex gap-2 pt-3 border-t border-gray-100">
        <button type="button" onclick="shareProfile('${p.id}')" class="flex-1 py-2.5 rounded-xl bg-charcoal text-white text-xs font-semibold">Share Passport</button>
        <button type="button" onclick="closeModal(); navigateTo('teammates')" class="px-4 py-2.5 rounded-xl bg-canvas border border-gray-200 text-xs font-semibold">Find Team</button>
      </div>
    </div>`);
}

function renderLeaderboard() {
  const el = document.getElementById("leaderboardList");
  if (!el || !state.user) return;
  const builders = state.students.map((s) => Object.assign({}, s, { score: computeCollabScore(s) }));
  builders.push({ id: state.user.id, name: state.user.name, initials: state.user.initials, college: state.user.college, score: computeCollabScore(state.user) });
  builders.sort((a, b) => b.score - a.score);

  el.innerHTML = builders
    .slice(0, 5)
    .map(
      (b, i) => `
      <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-canvas border border-gray-200">
        <div class="flex items-center gap-2 min-w-0">
          <span class="w-5 text-center text-xs font-black text-muted">${i + 1}</span>
          <div class="w-7 h-7 rounded-full bg-charcoal text-limeu font-bold text-[10px] flex items-center justify-center shrink-0">${escapeHtml(b.initials)}</div>
          <div class="min-w-0">
            <div class="text-xs font-bold text-charcoal truncate">${escapeHtml(b.name)}</div>
            <div class="text-[10px] text-muted truncate">${escapeHtml(b.college)}</div>
          </div>
        </div>
        <span class="text-xs font-black text-limeu-dark">${b.score}</span>
      </div>`
    )
    .join("");
}

async function endorseSkill(studentId) {
  const skill = (document.getElementById("endorseSkillSel") || {}).value;
  if (!skill) return;
  try {
    await API.endorseSkill(state.user.id, studentId, skill);
    showToast("Endorsement sent for " + skill);
    openStudentModal(studentId);
  } catch (err) {
    toastError(err);
  }
}

async function openImpactReport(projId) {
  const p = state.projects.find((x) => x.id === projId);
  if (!p) return;
  let summary = "";
  try {
    summary = await AI.summarizeProject(p);
  } catch (_) {
    summary = p.description || "A student-built project.";
  }
  const done = (p.tasks || []).filter((t) => t.status === "Done").length;
  openModal(`
    <div class="flex items-center justify-between mb-3">
      <h2 class="text-lg font-black text-charcoal">Impact Report — ${escapeHtml(p.title)}</h2>
      <button type="button" onclick="closeModal()" class="p-1.5 rounded-full hover:bg-canvas text-muted">${icon("close", "w-4 h-4")}</button>
    </div>
    <div class="grid grid-cols-3 gap-2 mb-4">
      <div class="p-3 rounded-xl bg-canvas border border-gray-200"><div class="text-lg font-black text-charcoal">${p.members.length}</div><div class="text-[10px] text-muted">Teammates</div></div>
      <div class="p-3 rounded-xl bg-canvas border border-gray-200"><div class="text-lg font-black text-charcoal">${done}</div><div class="text-[10px] text-muted">Tasks Done</div></div>
      <div class="p-3 rounded-xl bg-canvas border border-gray-200"><div class="text-lg font-black text-limeu-dark">${computeCollabScore(p)}</div><div class="text-[10px] text-muted">Collab Score</div></div>
    </div>
    <p class="text-sm text-charcoal whitespace-pre-line mb-4">${escapeHtml(summary)}</p>
    <button type="button" onclick="shareProfile('${p.creatorId}')" class="w-full py-2.5 rounded-xl bg-charcoal text-white text-xs font-semibold">Share Project</button>`);
}

async function generateTeamCharter(projId) {
  const p = state.projects.find((x) => x.id === projId);
  if (!p) return;
  try {
    const text = await AI.teamCharter(p, p.members);
    await API.createProjectUpdate(projId, state.user.id, "charter", text);
    openModal(`
      <div class="flex items-center justify-between mb-3">
        <h2 class="text-lg font-black text-charcoal">Team Charter — ${escapeHtml(p.title)}</h2>
        <button type="button" onclick="closeModal()" class="p-1.5 rounded-full hover:bg-canvas text-muted">${icon("close", "w-4 h-4")}</button>
      </div>
      <div class="text-sm text-charcoal whitespace-pre-line">${escapeHtml(text)}</div>`);
    showToast("Team charter generated");
  } catch (err) {
    toastError(err);
  }
}

async function generateRetrospective(projId) {
  const p = state.projects.find((x) => x.id === projId);
  if (!p) return;
  try {
    const text = await AI.retrospective(p, p.messages);
    await API.createProjectUpdate(projId, state.user.id, "retrospective", text);
    openModal(`
      <div class="flex items-center justify-between mb-3">
        <h2 class="text-lg font-black text-charcoal">Retrospective — ${escapeHtml(p.title)}</h2>
        <button type="button" onclick="closeModal()" class="p-1.5 rounded-full hover:bg-canvas text-muted">${icon("close", "w-4 h-4")}</button>
      </div>
      <div class="text-sm text-charcoal whitespace-pre-line">${escapeHtml(text)}</div>`);
    showToast("Retrospective generated");
  } catch (err) {
    toastError(err);
  }
}

function renderBuildLogHtml(project, updates) {
  const rows = (updates || [])
    .map((u) => {
      const author =
        u.author_id === state.user.id
          ? state.user.name
          : state.students.find((s) => s.id === u.author_id)?.name || "Teammate";
      return `<div class="p-3 rounded-xl bg-canvas border border-gray-200">
        <div class="flex items-center justify-between text-[11px] mb-1">
          <span class="font-bold text-charcoal">${escapeHtml(author)}</span>
          <span class="text-muted">${escapeHtml(API.formatTime(u.created_at))}</span>
        </div>
        <div class="text-xs text-charcoal">${escapeHtml(u.text)}</div>
      </div>`;
    })
    .join("");

  return `
    <form onsubmit="addBuildUpdate(event, '${project.id}')" class="flex gap-2 mb-4">
      <input id="buildUpdateInput" type="text" required placeholder="Share a build update or milestone..." class="flex-1 px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200 text-sm" />
      <button type="submit" class="px-4 py-2 rounded-xl bg-charcoal text-white text-xs font-semibold">Post</button>
    </form>
    <div class="space-y-2 max-h-80 overflow-y-auto">${rows || '<div class="text-xs text-muted py-4 text-center">No build updates yet.</div>'}</div>`;
}

async function addBuildUpdate(e, projId) {
  e.preventDefault();
  const text = (document.getElementById("buildUpdateInput") || {}).value.trim();
  if (!text) return;
  try {
    await API.createProjectUpdate(projId, state.user.id, "update", text);
    renderWorkspaces();
    showToast("Build update posted");
  } catch (err) {
    toastError(err);
  }
}

function openOpportunityModal() {
  openModal(`
    <div class="flex items-center justify-between mb-4">
      <h2 class="text-lg font-black text-charcoal">Post an Opportunity</h2>
      <button type="button" onclick="closeModal()" class="p-1.5 rounded-full hover:bg-canvas text-muted">${icon("close", "w-4 h-4")}</button>
    </div>
    <form onsubmit="submitOpportunity(event)" class="space-y-3 text-sm">
      <div><label class="block text-xs font-bold text-muted uppercase mb-1">Title</label><input id="oppTitle" type="text" required class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200" /></div>
      <div><label class="block text-xs font-bold text-muted uppercase mb-1">Organization</label><input id="oppOrg" type="text" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200" /></div>
      <div><label class="block text-xs font-bold text-muted uppercase mb-1">Category</label><select id="oppCategory" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200"><option>Internship</option><option>Freelance</option><option>Research</option><option>Open Source</option><option>Volunteer</option></select></div>
      <div><label class="block text-xs font-bold text-muted uppercase mb-1">Description</label><textarea id="oppDesc" rows="3" required class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200"></textarea></div>
      <div><label class="block text-xs font-bold text-muted uppercase mb-1">Contact URL (optional)</label><input id="oppUrl" type="url" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200" /></div>
      <button type="submit" class="w-full py-2.5 rounded-xl bg-charcoal text-white text-xs font-bold">Publish Opportunity ${icon("arrowRight","w-3.5 h-3.5")}</button>
    </form>`);
}

async function submitOpportunity(e) {
  e.preventDefault();
  const payload = {
    title: (document.getElementById("oppTitle") || {}).value.trim(),
    org: (document.getElementById("oppOrg") || {}).value.trim(),
    category: (document.getElementById("oppCategory") || {}).value,
    description: (document.getElementById("oppDesc") || {}).value.trim(),
    contactUrl: (document.getElementById("oppUrl") || {}).value.trim(),
    createdBy: state.user.id
  };
  if (!payload.title) return;
  try {
    await API.createOpportunity(payload);
    await refreshAll();
    closeModal();
    showToast("Opportunity published");
  } catch (err) {
    toastError(err);
  }
}

function openOfficeHourModal() {
  openModal(`
    <div class="flex items-center justify-between mb-4">
      <h2 class="text-lg font-black text-charcoal">Host Office Hours</h2>
      <button type="button" onclick="closeModal()" class="p-1.5 rounded-full hover:bg-canvas text-muted">${icon("close", "w-4 h-4")}</button>
    </div>
    <form onsubmit="submitOfficeHour(event)" class="space-y-3 text-sm">
      <div><label class="block text-xs font-bold text-muted uppercase mb-1">Title</label><input id="ohTitle" type="text" required class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200" /></div>
      <div class="grid grid-cols-2 gap-3">
        <div><label class="block text-xs font-bold text-muted uppercase mb-1">Date</label><input id="ohDate" type="text" required placeholder="e.g. Dec 5, 6 PM" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200" /></div>
        <div><label class="block text-xs font-bold text-muted uppercase mb-1">Mode</label><select id="ohMode" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200"><option>Online</option><option>In-Person</option></select></div>
      </div>
      <div><label class="block text-xs font-bold text-muted uppercase mb-1">Seats</label><input id="ohSeats" type="number" min="1" value="5" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200" /></div>
      <button type="submit" class="w-full py-2.5 rounded-xl bg-charcoal text-white text-xs font-bold">Publish Office Hours ${icon("arrowRight","w-3.5 h-3.5")}</button>
    </form>`);
}

async function submitOfficeHour(e) {
  e.preventDefault();
  const payload = {
    mentorId: state.user.id,
    title: (document.getElementById("ohTitle") || {}).value.trim(),
    date: (document.getElementById("ohDate") || {}).value.trim(),
    mode: (document.getElementById("ohMode") || {}).value,
    seats: Number((document.getElementById("ohSeats") || {}).value) || 5
  };
  if (!payload.title) return;
  try {
    await API.createOfficeHour(payload);
    await refreshAll();
    closeModal();
    showToast("Office hours published");
  } catch (err) {
    toastError(err);
  }
}

async function toggleOfficeHourBooking(id) {
  const booked = (state.officeHourBookings || []).includes(id);
  try {
    await API.setOfficeHourBooking(id, state.user.id, !booked);
    await refreshAll();
    showToast(booked ? "Booking cancelled" : "Seat booked");
  } catch (err) {
    toastError(err);
  }
}

/* ------------------------------------------------------------------ render */

function renderCurrentView() {
  if (!state.user) return;
  renderNotifications();
  switch (state.currentView) {
    case "home":
      renderHome();
      break;
    case "explore":
      renderMarketplace();
      break;
    case "teammates":
      renderTeammates();
      break;
    case "connections":
      renderConnectionsPage();
      break;
    case "workspaces":
      renderWorkspaces();
      break;
    case "hackathons":
      renderHackathons();
      break;
    case "challenges":
      renderChallenges();
      break;
    case "dashboard":
      renderDashboard();
      break;
    case "skill-swap":
      renderSkillSwap();
      break;
    case "demo-feed":
      renderDemoFeed();
      break;
    case "incubator":
      renderIncubator();
      break;
    case "cofounder":
      renderCoFounder();
      break;
    case "kudos":
      renderKudosWall();
      break;
    default:
      renderHome();
  }
}

/* --------------------------------------------------------------- skill swap marketplace */

async function renderSkillSwap() {
  try {
    const [offers, requests, swaps] = await Promise.all([
      API.listSkillOffers(),
      API.listSkillRequests(),
      state.user ? API.listSkillSwaps(state.user.id) : Promise.resolve([])
    ]);

    const offersEl = document.getElementById("skillOffersList");
    if (offersEl) {
      offersEl.innerHTML = offers.length
        ? offers.map((o) => {
            const isOwn = state.user && o.user_id === state.user.id;
            return `
              <div class="skill-card bg-white rounded-2xl border border-gray-200 p-4 shadow-sm">
                <div class="flex items-center justify-between mb-2">
                  <div class="flex items-center gap-2">
                    <div class="w-8 h-8 rounded-full bg-charcoal text-limeu font-bold text-xs flex items-center justify-center">${escapeHtml(o.profiles?.initials || "ST")}</div>
                    <div>
                      <div class="text-sm font-bold text-charcoal">${escapeHtml(o.profiles?.name || "Student")}</div>
                      <div class="text-[10px] text-muted">${escapeHtml(o.profiles?.college || "")}</div>
                    </div>
                  </div>
                  ${isOwn ? `<button type="button" onclick="deleteSkillOffer('${o.id}')" class="text-xs text-red-600 hover:underline">Delete</button>` : ""}
                </div>
                <div class="text-xl font-black text-charcoal mb-1">${escapeHtml(o.skill)}</div>
                <div class="text-xs text-muted mb-3">${escapeHtml(o.description || "No description")}</div>
                <button type="button" onclick="toggleSkillOffer('${o.id}', ${!o.is_active})" class="px-3 py-1.5 rounded-full text-xs font-bold ${o.is_active ? "bg-charcoal text-white hover:bg-neutral-800" : "bg-gray-100 text-charcoal border border-gray-200"}">
                  ${o.is_active ? "Active" : "Inactive"}
                </button>
              </div>`;
          }).join("")
        : '<div class="text-xs text-muted py-6 text-center">No skills offered yet. Be the first!</div>';
    }

    const requestsEl = document.getElementById("skillRequestsList");
    if (requestsEl) {
      requestsEl.innerHTML = requests.length
        ? requests.map((r) => {
            const isOwn = state.user && r.user_id === state.user.id;
            return `
              <div class="skill-card bg-white rounded-2xl border border-gray-200 p-4 shadow-sm">
                <div class="flex items-center justify-between mb-2">
                  <div class="flex items-center gap-2">
                    <div class="w-8 h-8 rounded-full bg-charcoal text-limeu font-bold text-xs flex items-center justify-center">${escapeHtml(r.profiles?.initials || "ST")}</div>
                    <div>
                      <div class="text-sm font-bold text-charcoal">${escapeHtml(r.profiles?.name || "Student")}</div>
                      <div class="text-[10px] text-muted">${escapeHtml(r.profiles?.college || "")}</div>
                    </div>
                  </div>
                  ${isOwn ? `<button type="button" onclick="deleteSkillRequest('${r.id}')" class="text-xs text-red-600 hover:underline">Delete</button>` : ""}
                </div>
                <div class="text-xl font-black text-charcoal mb-1">${escapeHtml(r.skill)}</div>
                <div class="text-xs text-muted mb-3">${escapeHtml(r.description || "No description")}</div>
                ${!isOwn ? `<button type="button" onclick="requestSkillSwap('${r.id}')" class="w-full py-2 rounded-xl bg-charcoal text-white text-xs font-bold hover:bg-neutral-800">I can teach this ${icon("arrowRight","w-3.5 h-3.5")}</button>` : `<button type="button" onclick="toggleSkillRequest('${r.id}', ${!r.is_active})" class="w-full py-2 rounded-xl text-xs font-bold ${r.is_active ? "bg-charcoal text-white hover:bg-neutral-800" : "bg-gray-100 text-charcoal border border-gray-200"}">${r.is_active ? "Active" : "Inactive"}</button>`}
              </div>`;
          }).join("")
        : '<div class="text-xs text-muted py-6 text-center">No skill requests yet.</div>';
    }

    const swapsEl = document.getElementById("mySkillSwapsList");
    if (swapsEl) {
      swapsEl.innerHTML = swaps.length
        ? swaps.map((s) => {
            const statusColor = s.status === "accepted" ? "bg-emerald-100 text-emerald-800" : s.status === "completed" ? "bg-limeu text-charcoal" : s.status === "cancelled" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-800";
            return `
              <div class="bg-white rounded-2xl border border-gray-200 p-4 shadow-sm">
                <div class="flex items-center justify-between mb-2">
                  <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${statusColor}">${escapeHtml(s.status)}</span>
                </div>
                <div class="text-sm font-semibold text-charcoal mb-1">Swap: ${escapeHtml(s.skill_offers?.skill || "")} &#8596; ${escapeHtml(s.skill_requests?.skill || "")}</div>
                <div class="text-xs text-muted mb-3">Started ${API.formatTime(s.created_at)}</div>
                ${s.status === "pending" ? `<div class="flex gap-2"><button type="button" onclick="updateSkillSwap('${s.id}', 'accepted')" class="flex-1 py-2 rounded-xl bg-charcoal text-white text-xs font-bold">Accept</button><button type="button" onclick="updateSkillSwap('${s.id}', 'cancelled')" class="px-3 py-2 rounded-xl bg-white border border-gray-200 text-xs font-bold">Cancel</button></div>` : s.status === "accepted" ? `<button type="button" onclick="updateSkillSwap('${s.id}', 'completed')" class="w-full py-2 rounded-xl bg-limeu text-charcoal text-xs font-bold">Mark Completed</button>` : ""}
              </div>`;
          }).join("")
        : '<div class="text-xs text-muted py-6 text-center">No active swaps yet.</div>';
    }
  } catch (err) {
    toastError(err);
  }
}

async function openSkillSwapModal() {
  if (!state.user) { navigateTo("dashboard"); return; }
  openModal(`
    <div class="flex items-start justify-between mb-4">
      <h2 class="text-lg font-black text-charcoal">Offer a Skill</h2>
      <button type="button" onclick="closeModal()" class="p-1.5 rounded-full hover:bg-canvas text-muted">${icon("close", "w-4 h-4")}</button>
    </div>
    <form onsubmit="submitSkillOffer(event)" class="space-y-4 text-sm">
      <div><label class="block text-xs font-bold uppercase text-muted mb-1">Skill you can teach</label><input id="swapSkill" type="text" required placeholder="e.g. React, Python, UI Design" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200" /></div>
      <div><label class="block text-xs font-bold uppercase text-muted mb-1">Description (optional)</label><textarea id="swapDesc" rows="2" placeholder="What will they learn?" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200"></textarea></div>
      <div class="flex justify-end gap-2 pt-2"><button type="button" onclick="closeModal()" class="px-5 py-2.5 rounded-full border border-gray-300 text-xs font-semibold">Cancel</button><button type="submit" class="px-6 py-2.5 rounded-full bg-charcoal text-white text-xs font-semibold hover:bg-neutral-800">Offer Skill ${icon("arrowRight","w-3.5 h-3.5")}</button></div>
    </form>`);
}

async function submitSkillOffer(e) {
  e.preventDefault();
  const skill = (document.getElementById("swapSkill") || {}).value.trim();
  const desc = (document.getElementById("swapDesc") || {}).value.trim();
  if (!skill) return;
  try { await API.createSkillOffer(skill, desc); closeModal(); await renderSkillSwap(); showToast("Skill offered!"); }
  catch (err) { toastError(err); }
}

async function deleteSkillOffer(id) {
  try { await API.deleteSkillOffer(id); await renderSkillSwap(); showToast("Skill offer removed"); }
  catch (err) { toastError(err); }
}

async function toggleSkillOffer(id, isActive) {
  try { await API.updateSkillOffer(id, isActive); await renderSkillSwap(); showToast(isActive ? "Skill offer activated" : "Skill offer deactivated"); }
  catch (err) { toastError(err); }
}

async function deleteSkillRequest(id) {
  try { await API.deleteSkillRequest(id); await renderSkillSwap(); showToast("Skill request removed"); }
  catch (err) { toastError(err); }
}

async function toggleSkillRequest(id, isActive) {
  try { await API.updateSkillRequest(id, isActive); await renderSkillSwap(); showToast(isActive ? "Skill request activated" : "Skill request deactivated"); }
  catch (err) { toastError(err); }
}

async function requestSkillSwap(requestId) {
  if (!state.user) return;
  try {
    const offers = await API.listSkillOffers();
    const myOffer = offers.find((o) => o.user_id === state.user.id);
    if (!myOffer) { showToast("You need to offer a skill first before requesting a swap."); return; }
    await API.createSkillSwap(myOffer.id, requestId);
    showToast("Swap request sent!");
    await renderSkillSwap();
  } catch (err) { toastError(err); }
}

async function updateSkillSwap(swapId, status) {
  try { await API.updateSkillSwap(swapId, status); await renderSkillSwap(); showToast(`Swap marked as ${status}`); }
  catch (err) { toastError(err); }
}

/* --------------------------------------------------------------- build in public demo feed */

async function renderDemoFeed() {
  const container = document.getElementById("demoFeedContainer");
  if (!container) return;
  try {
    const demos = await API.listProjectDemos(state.user ? state.user.id : null);
    container.innerHTML = demos.length ? demos.map((d, idx) => `
      <div class="feed-post bg-white rounded-2xl border border-gray-100 mb-4 overflow-hidden shadow-sm">
        <div class="px-4 py-3 border-b border-gray-100 flex items-center justify-between">
          <div class="flex items-center gap-2.5">
            <div class="w-9 h-9 rounded-full bg-charcoal text-limeu font-bold text-xs flex items-center justify-center shrink-0">${escapeHtml(d.profiles?.initials || "ST")}</div>
            <div>
              <div class="text-sm font-bold text-charcoal leading-tight">${escapeHtml(d.profiles?.name || "Builder")}</div>
              <div class="text-[10px] text-muted">${escapeHtml(d.projects?.title || "Project")}</div>
            </div>
          </div>
          ${d.user_id === (state.user && state.user.id) ? `<button type="button" onclick="deleteDemo('${d.id}')" class="text-[10px] text-muted hover:text-red-600">Delete</button>` : ""}
        </div>
        <div class="relative aspect-video bg-gray-100 overflow-hidden group">
          <img src="${escapeHtml(d.image_url)}" alt="${escapeHtml(d.caption || "Project demo")}" class="w-full h-full object-cover demo-image fade-in-img" style="animation-delay: ${idx * 0.08}s" onerror="this.style.display='none'" />
          <div class="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300 flex items-end p-4">
            <div class="w-full"><div class="text-xs font-bold text-white mb-1">${escapeHtml(d.caption || "Check out my build!")}</div><div class="text-[10px] text-gray-200">${API.formatTime(d.created_at)}</div></div>
          </div>
        </div>
        <div class="p-3">
          <div class="flex items-center gap-3">
            <button type="button" id="likeBtn-${d.id}" onclick="toggleDemoLikeUI('${d.id}')" class="heart-btn ${d.isLiked ? "liked" : ""} p-1.5 rounded-full hover:bg-gray-100 transition-colors text-lg">${d.isLiked ? "\u2764\uFE0F" : "\uD83E\uDD0D"}</button>
            <span id="likeCount-${d.id}" class="text-xs font-semibold text-charcoal">${d.likes_count || 0}</span>
          </div>
          ${d.caption ? `<div class="text-xs text-charcoal mt-2 leading-snug">${escapeHtml(d.caption)}</div>` : ""}
        </div>
      </div>`).join("") : '<div class="text-center text-sm text-muted py-16">No demos yet. Post the first build!</div>';
  } catch (err) { toastError(err); }
}

async function toggleDemoLikeUI(demoId) {
  if (!state.user) return;
  try {
    const btn = document.getElementById("likeBtn-" + demoId);
    const countEl = document.getElementById("likeCount-" + demoId);
    const isLiked = btn.classList.contains("liked");
    const newLiked = !isLiked;
    btn.classList.toggle("liked", newLiked);
    btn.textContent = newLiked ? "\u2764\uFE0F" : "\uD83E\uDD0D";
    const currentCount = parseInt(countEl.textContent) || 0;
    countEl.textContent = newLiked ? currentCount + 1 : Math.max(0, currentCount - 1);
    if (newLiked) {
      const burst = document.createElement("div");
      burst.className = "like-burst";
      burst.textContent = "\u2764\uFE0F";
      burst.style.left = "30px";
      burst.style.bottom = "20px";
      btn.parentElement.appendChild(burst);
      setTimeout(() => burst.remove(), 600);
    }
    await API.toggleDemoLike(demoId, state.user.id);
  } catch (err) { toastError(err); await renderDemoFeed(); }
}

async function openDemoUploadModal() {
  if (!state.user) { navigateTo("dashboard"); return; }
  const mine = myProjects();
  if (!mine.length) { showToast("Create a project first to post a demo."); return; }
  openModal(`
    <div class="flex items-start justify-between mb-4">
      <h2 class="text-lg font-black text-charcoal">Post Demo Picture</h2>
      <button type="button" onclick="closeModal()" class="p-1.5 rounded-full hover:bg-canvas text-muted">${icon("close", "w-4 h-4")}</button>
    </div>
    <form onsubmit="submitDemoUpload(event)" class="space-y-4 text-sm">
      <div><label class="block text-xs font-bold uppercase text-muted mb-1">Project</label><select id="demoProjectId" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200">${mine.map((p) => `<option value="${p.id}">${escapeHtml(p.title)}</option>`).join("")}</select></div>
      <div><label class="block text-xs font-bold uppercase text-muted mb-1">Caption</label><textarea id="demoCaption" rows="2" placeholder="What are you building?" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200"></textarea></div>
      <div><label class="block text-xs font-bold uppercase text-muted mb-1">Caption</label><textarea id="demoCaption" rows="2" placeholder="What are you building?" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200"></textarea></div>
      <div><label class="block text-xs font-bold uppercase text-muted mb-1">Image</label>
        <input id="demoImageFile" type="file" accept="image/*" onchange="document.getElementById('demoImageUrl').value=''" class="w-full text-xs mb-2" />
        <div class="text-[10px] text-muted mb-1">or paste a URL</div>
        <input id="demoImageUrl" type="url" placeholder="https://..." class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200" />
      </div>
      <div class="flex justify-end gap-2 pt-2"><button type="button" onclick="closeModal()" class="px-5 py-2.5 rounded-full border border-gray-300 text-xs font-semibold">Cancel</button><button type="submit" id="demoSubmitBtn" class="px-6 py-2.5 rounded-full bg-charcoal text-white text-xs font-semibold hover:bg-neutral-800">Post Demo ${icon("arrowRight","w-3.5 h-3.5")}</button></div>
    </form>`);
}

async function submitDemoUpload(e) {
  e.preventDefault();
  const projectId = (document.getElementById("demoProjectId") || {}).value;
  const caption = (document.getElementById("demoCaption") || {}).value.trim();
  const file = (document.getElementById("demoImageFile") || {}).files;
  let imageUrl = (document.getElementById("demoImageUrl") || {}).value.trim();
  if (!projectId) return;
  const btn = document.getElementById("demoSubmitBtn");
  try {
    if (file && file[0]) {
      if (btn) { btn.disabled = true; btn.textContent = "Uploading..."; }
      imageUrl = await API.uploadDemoImage(state.user.id, file[0]);
    }
    if (!imageUrl) { showToast("Choose an image or paste a URL."); if (btn) { btn.disabled = false; btn.textContent = "Post Demo"; } return; }
    await API.createProjectDemo(projectId, state.user.id, imageUrl, caption);
    closeModal();
    await renderDemoFeed();
    showToast("Demo posted!");
  } catch (err) { toastError(err); if (btn) { btn.disabled = false; btn.innerHTML = 'Post Demo ' + icon("arrowRight","w-3.5 h-3.5"); } }
}

async function deleteDemo(id) {
  if (!confirm("Delete this demo?")) return;
  try { await API.deleteProjectDemo(id); await renderDemoFeed(); showToast("Demo deleted"); }
  catch (err) { toastError(err); }
}

/* --------------------------------------------------------------- project incubator bridge */

async function renderIncubator() {
  try {
    const apps = await API.listIncubatorApplications();
    const container = document.getElementById("incubatorApplicationsList");
    if (!container) return;
    const myApps = state.user ? apps.filter((a) => a.applicant_id === state.user.id) : [];
    const createdApps = state.user ? apps.filter((a) => a.projects && publicIsProjectCreator(a.project_id, state.user.id)) : [];

    container.innerHTML = `
      <div class="space-y-6">
        <div>
          <h2 class="font-bold text-lg text-charcoal mb-4">My Applications</h2>
          ${myApps.length ? myApps.map((a) => `
            <div class="bg-white rounded-2xl border border-gray-200 p-4 shadow-sm mb-3">
              <div class="flex items-center justify-between mb-2"><span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${a.status === "accepted" ? "bg-emerald-100 text-emerald-800" : a.status === "rejected" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-800"}">${escapeHtml(a.status)}</span></div>
              <div class="text-sm font-semibold text-charcoal mb-1">${escapeHtml(a.projects?.title || "Project")}</div>
              <div class="text-xs text-muted mb-3">${escapeHtml(a.message || "")}</div>
              <div class="text-xs text-muted">Applied ${API.formatTime(a.created_at)}</div>
            </div>`).join("") : '<div class="text-xs text-muted py-4 text-center">No applications yet.</div>'}
        </div>
        <div>
          <h2 class="font-bold text-lg text-charcoal mb-4">Applications to My Projects</h2>
          ${createdApps.length ? createdApps.map((a) => `
            <div class="bg-white rounded-2xl border border-gray-200 p-4 shadow-sm mb-3">
              <div class="flex items-center justify-between mb-2"><span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${a.status === "accepted" ? "bg-emerald-100 text-emerald-800" : a.status === "rejected" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-800"}">${escapeHtml(a.status)}</span></div>
              <div class="text-sm font-semibold text-charcoal mb-1">${escapeHtml(a.profiles?.name || "Applicant")}</div>
              <div class="text-xs text-muted mb-3">${escapeHtml(a.message || "")}</div>
              ${a.status === "pending" ? `<div class="flex gap-2"><button type="button" onclick="reviewIncubatorApp('${a.id}', 'accepted')" class="flex-1 py-2 rounded-xl bg-charcoal text-white text-xs font-bold">Accept</button><button type="button" onclick="reviewIncubatorApp('${a.id}', 'rejected')" class="px-3 py-2 rounded-xl bg-white border border-gray-200 text-xs font-bold">Reject</button></div>` : ""}
            </div>`).join("") : '<div class="text-xs text-muted py-4 text-center">No applications to your projects yet.</div>'}
        </div>
      </div>`;
  } catch (err) { toastError(err); }
}

function publicIsProjectCreator(projectId, userId) {
  const p = state.projects.find((x) => x.id === projectId);
  return p && p.creatorId === userId;
}

async function openIncubatorApplicationModal() {
  if (!state.user) { navigateTo("dashboard"); return; }
  const mine = myProjects();
  if (!mine.length) { showToast("Create a project first to apply to incubator."); return; }
  openModal(`
    <div class="flex items-start justify-between mb-4">
      <h2 class="text-lg font-black text-charcoal">Apply to Incubator</h2>
      <button type="button" onclick="closeModal()" class="p-1.5 rounded-full hover:bg-canvas text-muted">${icon("close", "w-4 h-4")}</button>
    </div>
    <form onsubmit="submitIncubatorApplication(event)" class="space-y-4 text-sm">
      <div><label class="block text-xs font-bold uppercase text-muted mb-1">Project</label><select id="incubatorProjectId" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200">${mine.map((p) => `<option value="${p.id}">${escapeHtml(p.title)}</option>`).join("")}</select></div>
      <div><label class="block text-xs font-bold uppercase text-muted mb-1">Why should your project join?</label><textarea id="incubatorMessage" rows="3" required placeholder="Tell us about your project's impact, team, and goals..." class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200"></textarea></div>
      <div class="flex justify-end gap-2 pt-2"><button type="button" onclick="closeModal()" class="px-5 py-2.5 rounded-full border border-gray-300 text-xs font-semibold">Cancel</button><button type="submit" class="px-6 py-2.5 rounded-full bg-charcoal text-white text-xs font-semibold hover:bg-neutral-800">Submit Application ${icon("arrowRight","w-3.5 h-3.5")}</button></div>
    </form>`);
}

async function submitIncubatorApplication(e) {
  e.preventDefault();
  const projectId = (document.getElementById("incubatorProjectId") || {}).value;
  const message = (document.getElementById("incubatorMessage") || {}).value.trim();
  if (!projectId || !message) return;
  try { await API.createIncubatorApplication(projectId, state.user.id, message); closeModal(); await renderIncubator(); showToast("Application submitted!"); }
  catch (err) { toastError(err); }
}

async function reviewIncubatorApp(appId, status) {
  if (!state.user) return;
  try { await API.updateIncubatorApplication(appId, status, state.user.id); await renderIncubator(); showToast(`Application ${status}`); }
  catch (err) { toastError(err); }
}

/* --------------------------------------------------------------- verified contribution passport */

async function renderVerifiedPassport(userId) {
  try {
    const verified = await API.getMyVerifiedTasks(userId);
    return verified.length;
  } catch (_) {
    return 0;
  }
}

async function openTaskVerificationModal(taskId, taskTitle) {
  if (!state.user) return;
  openModal(`
    <div class="flex items-start justify-between mb-4">
      <h2 class="text-lg font-black text-charcoal">Verify Contribution</h2>
      <button type="button" onclick="closeModal()" class="p-1.5 rounded-full hover:bg-canvas text-muted">${icon("close", "w-4 h-4")}</button>
    </div>
    <p class="text-xs text-muted mb-4">Confirm that you worked on <strong class="text-charcoal">${escapeHtml(taskTitle)}</strong>. Your verification builds a trusted contribution passport.</p>
    <form onsubmit="submitTaskVerification(event, '${taskId}')" class="space-y-4 text-sm">
      <div><label class="block text-xs font-bold uppercase text-muted mb-1">Evidence URL (optional)</label><input id="verifyEvidence" type="url" placeholder="https://github.com/..." class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200" /></div>
      <div class="flex justify-end gap-2 pt-2"><button type="button" onclick="closeModal()" class="px-5 py-2.5 rounded-full border border-gray-300 text-xs font-semibold">Cancel</button><button type="submit" class="px-6 py-2.5 rounded-full bg-charcoal text-white text-xs font-semibold hover:bg-neutral-800">Verify Contribution ${icon("arrowRight","w-3.5 h-3.5")}</button></div>
    </form>`);
}

async function submitTaskVerification(e, taskId) {
  e.preventDefault();
  const evidence = (document.getElementById("verifyEvidence") || {}).value.trim();
  try {
    await API.createTaskVerification(taskId, state.user.id, evidence);
    closeModal();
    showToast("Contribution verified!");
    if (state.currentView === "workspaces") renderWorkspaces();
  } catch (err) { toastError(err); }
}

/* --------------------------------------------------------------- trust score + tiers */

function computeTrustScore(stats) {
  stats = stats || {};
  let score = 0;
  score += Math.min(30, (stats.verifiedTasks || 0) * 6);
  score += Math.min(25, (stats.completedProjects || 0) * 8);
  score += Math.min(20, (stats.completedSwaps || 0) * 5);
  score += Math.min(15, (stats.endorsements || 0) * 3);
  score += Math.min(10, (stats.kudos || 0) * 2);
  return Math.max(0, Math.min(100, score));
}

function trustTier(score) {
  if (score >= 80) return { name: "Elite Builder", color: "bg-purple-100 text-purple-800", ring: "#9333ea" };
  if (score >= 55) return { name: "Trusted Builder", color: "bg-emerald-100 text-emerald-800", ring: "#10b981" };
  if (score >= 30) return { name: "Rising Builder", color: "bg-limeu-soft text-limeu-dark", ring: "#9AE61B" };
  return { name: "Rookie Builder", color: "bg-gray-100 text-charcoal", ring: "#9ca3af" };
}

/* --------------------------------------------------------------- achievement badges */

const BADGE_DEFS = [
  { key: "first_project", name: "First Spark", icon: "bulb", desc: "Posted your first project", check: (s) => s.createdProjects >= 1 },
  { key: "team_player", name: "Team Player", icon: "users", desc: "Joined 3 projects", check: (s) => s.joinedProjects >= 3 },
  { key: "verified_5", name: "Proven Builder", icon: "checkCircle", desc: "5 verified contributions", check: (s) => s.verifiedTasks >= 5 },
  { key: "swapper", name: "Skill Trader", icon: "spark", desc: "Completed 3 skill swaps", check: (s) => s.completedSwaps >= 3 },
  { key: "kudos_10", name: "Crowd Favorite", icon: "medal", desc: "Received 10 kudos", check: (s) => s.kudos >= 10 },
  { key: "finisher", name: "Finisher", icon: "trophy", desc: "Completed a project", check: (s) => s.completedProjects >= 1 },
  { key: "popular", name: "Rising Star", icon: "rocket", desc: "Trust score 55+", check: (s) => s.trustScore >= 55 }
];

async function gatherUserStats(userId) {
  const [myProjects, verified, swaps, kudos, badges] = await Promise.all([
    Promise.resolve(state.projects.filter((p) => p.creatorId === userId || (p.memberIds || []).includes(userId))),
    API.getMyVerifiedTasks(userId).catch(() => []),
    API.listSkillSwaps(userId).catch(() => []),
    API.listKudos().catch(() => []),
    API.listUserBadges(userId).catch(() => [])
  ]);
  const createdProjects = myProjects.filter((p) => p.creatorId === userId).length;
  const joinedProjects = myProjects.filter((p) => p.creatorId !== userId).length;
  const completedProjects = myProjects.filter((p) => p.completed).length;
  const completedSwaps = swaps.filter((s) => s.status === "completed").length;
  const kudosCount = kudos.filter((k) => k.receiver_id === userId).length;
  const stats = {
    createdProjects,
    joinedProjects,
    completedProjects,
    verifiedTasks: verified.length,
    completedSwaps,
    endorsements: 0,
    kudos: kudosCount,
    trustScore: 0,
    badges
  };
  stats.trustScore = computeTrustScore(stats);
  return stats;
}

async function checkAndAwardBadges() {
  if (!state.user) return;
  try {
    const stats = await gatherUserStats(state.user.id);
    const owned = new Set((stats.badges || []).map((b) => b.badge_key));
    for (const def of BADGE_DEFS) {
      if (!owned.has(def.key) && def.check(stats)) {
        await API.awardBadge(state.user.id, def.key);
        owned.add(def.key);
        showToast("Achievement unlocked: " + def.icon + " " + def.name);
      }
    }
  } catch (_) {}
}

/* --------------------------------------------------------------- kudos wall */

const KUDOS_COLORS = ["#FEF3C7", "#DBEAFE", "#FCE7F3", "#DCFCE7", "#EDE9FE", "#FFE4E6"];
const KUDOS_CATEGORIES = ["Great Teammate", "Fast Learner", "Creative Thinker", "Reliable", "Above & Beyond"];

async function renderKudosWall() {
  const grid = document.getElementById("kudosWallGrid");
  if (!grid) return;
  try {
    const kudos = await API.listKudos();
    if (!kudos.length) {
      grid.innerHTML = '<div class="text-center text-white/90 font-semibold py-20 col-span-full">The wall is empty. Be the first to pin kudos to a teammate!</div>';
      return;
    }
    grid.innerHTML = kudos.map((k, i) => {
      const rot = (k.rotation || ((i % 5) - 2) * 1.5).toFixed(2);
      const mine = state.user && (k.sender_id === state.user.id || k.receiver_id === state.user.id);
      return `
        <div class="pin-note rounded-md p-5 mb-5 break-inside-avoid" style="--rot:${rot}deg; background:${escapeHtml(k.color || "#FEF3C7")}; animation-delay:${(i % 8) * 0.06}s">
          <div class="pushpin"></div>
          <div class="text-[10px] font-black uppercase tracking-wider text-black/50 mb-1">${escapeHtml(k.category)}</div>
          <div class="text-sm text-charcoal leading-snug mb-3">${escapeHtml(k.message)}</div>
          <div class="flex items-center justify-between">
            <div class="text-[11px] font-bold text-charcoal/80">to ${escapeHtml(k.receiver?.name || "a builder")}</div>
            ${mine ? `<button type="button" onclick="deleteKudosNote('${k.id}')" class="text-[10px] text-black/40 hover:text-red-600">&times;</button>` : ""}
          </div>
          <div class="text-[10px] text-black/40 mt-1">— ${escapeHtml(k.sender?.name || "Anonymous")} · ${API.formatTime(k.created_at)}</div>
        </div>`;
    }).join("");
  } catch (err) { toastError(err); }
}

async function openKudosModal() {
  if (!state.user) { navigateTo("dashboard"); return; }
  const others = state.students.filter((s) => s.id !== state.user.id);
  if (!others.length) { showToast("No other builders to pin kudos to yet."); return; }
  openModal(`
    <div class="flex items-start justify-between mb-4">
      <h2 class="text-lg font-black text-charcoal">Pin Kudos</h2>
      <button type="button" onclick="closeModal()" class="p-1.5 rounded-full hover:bg-canvas text-muted">${icon("close", "w-4 h-4")}</button>
    </div>
    <form onsubmit="submitKudos(event)" class="space-y-4 text-sm">
      <div><label class="block text-xs font-bold uppercase text-muted mb-1">To</label><select id="kudosReceiver" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200">${others.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join("")}</select></div>
      <div><label class="block text-xs font-bold uppercase text-muted mb-1">Category</label><select id="kudosCategory" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200">${KUDOS_CATEGORIES.map((c) => `<option>${escapeHtml(c)}</option>`).join("")}</select></div>
      <div><label class="block text-xs font-bold uppercase text-muted mb-1">Note</label><textarea id="kudosMessage" rows="3" required maxlength="200" placeholder="What did they do that made a difference?" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200"></textarea></div>
      <div class="flex justify-end gap-2 pt-2"><button type="button" onclick="closeModal()" class="px-5 py-2.5 rounded-full border border-gray-300 text-xs font-semibold">Cancel</button><button type="submit" class="px-6 py-2.5 rounded-full bg-charcoal text-white text-xs font-semibold hover:bg-neutral-800">Pin to Wall ${icon("arrowRight","w-3.5 h-3.5")}</button></div>
    </form>`);
}

async function submitKudos(e) {
  e.preventDefault();
  const receiverId = (document.getElementById("kudosReceiver") || {}).value;
  const category = (document.getElementById("kudosCategory") || {}).value || KUDOS_CATEGORIES[0];
  const message = (document.getElementById("kudosMessage") || {}).value.trim();
  if (!receiverId || !message) return;
  try {
    const color = KUDOS_COLORS[Math.floor(Math.random() * KUDOS_COLORS.length)];
    const rotation = (Math.random() * 6 - 3);
    await API.createKudos(state.user.id, receiverId, category, message, color, rotation);
    await API.notifyUser(receiverId, "You received kudos: " + category + "!");
    closeModal();
    await renderKudosWall();
    showToast("Kudos pinned to the wall!");
    checkAndAwardBadges();
  } catch (err) { toastError(err); }
}

async function deleteKudosNote(id) {
  try { await API.deleteKudos(id); await renderKudosWall(); }
  catch (err) { toastError(err); }
}

/* --------------------------------------------------------------- co-founder match */

function renderCoFounder() {
  const container = document.getElementById("cofounderContent");
  if (!container) return;
  if (!state.user) { container.innerHTML = ""; return; }

  const myIdeas = state.projects.filter((p) => p.creatorId === state.user.id && !p.completed);
  const ideaPeople = state.projects
    .filter((p) => p.creatorId !== state.user.id && !p.completed)
    .map((p) => ({ project: p, score: computeMatchScore(p.skills) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);

  const skillPeople = state.students
    .map((s) => ({ student: s, score: computeMatchScore(s.skills) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);

  container.innerHTML = `
    <div class="grid lg:grid-cols-2 gap-8">
      <div>
        <h2 class="font-bold text-lg text-charcoal mb-4 inline-flex items-center gap-2">${icon("bulb", "w-5 h-5 text-limeu-dark")} Ideas Looking for Builders</h2>
        <div class="space-y-3">
          ${ideaPeople.length ? ideaPeople.map(({ project: p, score }) => `
            <div class="skill-card bg-white rounded-2xl border border-gray-200 p-4 shadow-sm">
              <div class="flex items-center justify-between mb-1">
                <div class="text-sm font-bold text-charcoal">${escapeHtml(p.title)}</div>
                <span class="px-2 py-0.5 rounded-full bg-limeu-soft text-limeu-dark text-[10px] font-extrabold">${score}% match</span>
              </div>
              <div class="text-xs text-muted mb-2">${escapeHtml(p.tagline)}</div>
              <div class="text-[11px] text-muted mb-3">Needs: ${p.neededRoles.map((r) => escapeHtml(r)).join(", ") || "anyone"}</div>
              <button type="button" onclick="openProjectModal('${p.id}')" class="w-full py-2 rounded-xl bg-charcoal text-white text-xs font-bold hover:bg-neutral-800 inline-flex items-center justify-center gap-1">View & Apply ${icon("arrowRight", "w-3.5 h-3.5")}</button>
            </div>`).join("") : '<div class="text-xs text-muted py-6 text-center">No open ideas right now.</div>'}
        </div>
      </div>
      <div>
        <h2 class="font-bold text-lg text-charcoal mb-4 inline-flex items-center gap-2">${icon("wrench", "w-5 h-5 text-limeu-dark")} Builders Looking for Ideas</h2>
        <div class="space-y-3">
          ${skillPeople.length ? skillPeople.map(({ student: s, score }) => `
            <div class="skill-card bg-white rounded-2xl border border-gray-200 p-4 shadow-sm">
              <div class="flex items-center justify-between mb-1">
                <div class="flex items-center gap-2">
                  <div class="w-8 h-8 rounded-full bg-charcoal text-limeu font-bold text-xs flex items-center justify-center">${escapeHtml(s.initials)}</div>
                  <div><div class="text-sm font-bold text-charcoal">${escapeHtml(s.name)}</div><div class="text-[10px] text-muted">${escapeHtml(s.role)}</div></div>
                </div>
                <span class="px-2 py-0.5 rounded-full bg-limeu-soft text-limeu-dark text-[10px] font-extrabold">${score}%</span>
              </div>
              <div class="text-[11px] text-muted mb-3">${(s.skills || []).slice(0, 4).map((sk) => escapeHtml(sk)).join(", ") || "Generalist"}</div>
              <div class="flex gap-2">
                <button type="button" onclick="openStudentModal('${s.id}')" class="flex-1 py-2 rounded-xl bg-charcoal text-white text-xs font-bold">View</button>
                <button type="button" onclick="connectStudent('${s.id}')" class="px-3 py-2 rounded-xl bg-canvas border border-gray-200 text-xs font-bold">Connect</button>
              </div>
            </div>`).join("") : '<div class="text-xs text-muted py-6 text-center">No builders yet.</div>'}
        </div>
      </div>
    </div>
    ${myIdeas.length ? `
    <div class="mt-8 bg-limeu-soft/40 border border-limeu/30 rounded-2xl p-5">
      <h3 class="font-bold text-sm text-charcoal mb-2">Your open ideas are visible to builders above</h3>
      <div class="flex flex-wrap gap-2">${myIdeas.map((p) => `<button type="button" onclick="openProjectModal('${p.id}')" class="px-3 py-1.5 rounded-full bg-white border border-gray-200 text-xs font-semibold">${escapeHtml(p.title)}</button>`).join("")}</div>
    </div>` : ""}`;
}

/* --------------------------------------------------------------- skill gap radar */

let _radarChart = null;
function renderSkillGapRadar(project) {
  const target = document.getElementById("skillGapRadar");
  if (!target || typeof Chart === "undefined") return;
  const needed = (project.neededRoles || []).slice(0, 6);
  const memberSkills = new Set();
  (project.memberIds || []).forEach((id) => {
    const s = state.students.find((x) => x.id === id);
    (s?.skills || []).forEach((sk) => memberSkills.add(sk.toLowerCase()));
  });
  (state.user?.skills || []).forEach((sk) => memberSkills.add(sk.toLowerCase()));
  const have = needed.map((r) => (memberSkills.has(r.toLowerCase()) ? 100 : 20));

  if (_radarChart) { _radarChart.destroy(); _radarChart = null; }
  _radarChart = new Chart(target.getContext("2d"), {
    type: "radar",
    data: {
      labels: needed.length ? needed : ["General"],
      datasets: [
        { label: "Team Coverage", data: needed.length ? have : [60], backgroundColor: "rgba(154,230,27,0.25)", borderColor: "#9AE61B", borderWidth: 2, pointBackgroundColor: "#4D7C0F" },
        { label: "Required", data: needed.length ? needed.map(() => 100) : [100], backgroundColor: "rgba(17,19,21,0.05)", borderColor: "#111315", borderWidth: 1.5, borderDash: [4, 4], pointRadius: 0 }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { position: "bottom", labels: { font: { size: 10 } } } },
      scales: { r: { beginAtZero: true, max: 100, ticks: { display: false }, grid: { color: "rgba(0,0,0,0.08)" }, pointLabels: { font: { size: 10 } } } }
    }
  });
}

/* --------------------------------------------------------------- team health */

function renderTeamHealth(project) {
  const tasks = project.tasks || [];
  const total = tasks.length;
  const done = tasks.filter((t) => t.status === "Done").length;
  const inProgress = tasks.filter((t) => t.status === "In Progress").length;
  const pct = total ? Math.round((done / total) * 100) : 0;

  const perMember = (project.memberIds || []).map((id, i) => {
    const name = (project.members || [])[i] || "Member";
    const assigned = tasks.filter((t) => t.assigneeId === id);
    const completed = assigned.filter((t) => t.status === "Done").length;
    const rate = assigned.length ? Math.round((completed / assigned.length) * 100) : 0;
    return { name, assigned: assigned.length, completed, rate };
  });

  const atRisk = perMember.filter((m) => m.assigned > 0 && m.rate < 34);

  return `
    <div class="bg-white rounded-2xl border border-gray-200 p-5 mb-4">
      <h3 class="text-xs font-bold uppercase tracking-wider text-muted mb-3">Team Health</h3>
      <div class="grid grid-cols-3 gap-3 mb-4">
        <div class="p-3 rounded-xl bg-canvas border border-gray-200"><div class="text-xl font-black text-charcoal">${pct}%</div><div class="text-[10px] text-muted">Overall Progress</div></div>
        <div class="p-3 rounded-xl bg-canvas border border-gray-200"><div class="text-xl font-black text-charcoal">${done}/${total}</div><div class="text-[10px] text-muted">Tasks Done</div></div>
        <div class="p-3 rounded-xl ${atRisk.length ? "bg-red-50 border-red-200" : "bg-canvas border-gray-200"} border"><div class="text-xl font-black ${atRisk.length ? "text-red-600" : "text-charcoal"}">${atRisk.length}</div><div class="text-[10px] text-muted">At-Risk Members</div></div>
      </div>
      <div class="space-y-2">
        ${perMember.map((m) => `
          <div class="flex items-center justify-between gap-2">
            <div class="text-xs font-semibold text-charcoal truncate w-28">${escapeHtml(m.name)}</div>
            <div class="flex-1 h-2 rounded-full bg-gray-100 overflow-hidden"><div class="h-full ${m.rate >= 66 ? "bg-emerald-500" : m.rate >= 34 ? "bg-amber-400" : "bg-red-400"}" style="width:${m.rate}%"></div></div>
            <div class="text-[10px] text-muted w-16 text-right">${m.completed}/${m.assigned}</div>
          </div>`).join("")}
      </div>
      ${atRisk.length ? `<div class="mt-3 text-[11px] text-red-600 font-semibold inline-flex items-center gap-1">${icon("warning", "w-3.5 h-3.5")} ${atRisk.map((m) => escapeHtml(m.name)).join(", ")} may need support.</div>` : ""}
    </div>`;
}

/* --------------------------------------------------------------- pitch deck generator */

function generatePitchDeck(projId) {
  const p = state.projects.find((x) => x.id === projId);
  if (!p) return;
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#111315";
  ctx.fillRect(0, 0, 1080, 1350);
  ctx.fillStyle = "#9AE61B";
  ctx.fillRect(0, 0, 1080, 18);
  ctx.fillRect(0, 1332, 1080, 18);

  ctx.fillStyle = "#9AE61B";
  ctx.font = "bold 34px Inter, sans-serif";
  ctx.fillText("CollabU  ·  PITCH", 80, 130);

  ctx.fillStyle = "#FFFFFF";
  ctx.font = "black 72px Inter, sans-serif";
  wrapText(ctx, p.title, 80, 260, 920, 80);

  ctx.fillStyle = "#9AE61B";
  ctx.font = "bold 40px Inter, sans-serif";
  wrapText(ctx, p.tagline || "", 80, 520, 920, 50);

  ctx.fillStyle = "#CBD5E1";
  ctx.font = "30px Inter, sans-serif";
  wrapText(ctx, (p.description || "").slice(0, 220), 80, 640, 920, 44);

  ctx.fillStyle = "#111315";
  ctx.fillRect(80, 920, 920, 2);

  ctx.fillStyle = "#9AE61B";
  ctx.font = "bold 30px Inter, sans-serif";
  ctx.fillText("SKILLS", 80, 990);
  ctx.fillStyle = "#FFFFFF";
  ctx.font = "28px Inter, sans-serif";
  wrapText(ctx, (p.skills || []).join("  ·  ") || "Open to all", 80, 1040, 920, 40);

  ctx.fillStyle = "#9AE61B";
  ctx.font = "bold 30px Inter, sans-serif";
  ctx.fillText("TEAM", 80, 1130);
  ctx.fillStyle = "#FFFFFF";
  ctx.font = "28px Inter, sans-serif";
  wrapText(ctx, (p.members || []).join(", ") || "Building the team", 80, 1180, 920, 40);

  ctx.fillStyle = "#64748B";
  ctx.font = "24px Inter, sans-serif";
  ctx.fillText(p.category + "  ·  " + p.type + "  ·  " + p.college, 80, 1290);

  const link = document.createElement("a");
  link.download = (p.title || "collabu").replace(/[^a-z0-9]+/gi, "-").toLowerCase() + "-pitch.png";
  link.href = canvas.toDataURL("image/png");
  link.click();
  showToast("Pitch deck downloaded!");
}

function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
  const words = String(text || "").split(" ");
  let line = "";
  let curY = y;
  for (let n = 0; n < words.length; n++) {
    const test = line + words[n] + " ";
    if (ctx.measureText(test).width > maxWidth && n > 0) {
      ctx.fillText(line, x, curY);
      line = words[n] + " ";
      curY += lineHeight;
    } else {
      line = test;
    }
  }
  ctx.fillText(line, x, curY);
}

/* --------------------------------------------------------------- dark mode */

function applyDark(on) {
  document.documentElement.classList.toggle("dark", on);
  const dt = document.getElementById("darkToggle");
  if (dt) dt.checked = on;
  try { localStorage.setItem("collabu-dark", on ? "1" : "0"); } catch (_) {}
}
function toggleDarkMode(on) { applyDark(on); }
function initDarkMode() {
  let pref = null;
  try { pref = localStorage.getItem("collabu-dark"); } catch (_) {}
  if (pref === null) pref = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "1" : "0";
  applyDark(pref === "1");
}

/* --------------------------------------------------------------- command palette */

let cmdkActive = 0;
function openCmdk() {
  const bd = document.getElementById("cmdkBackdrop");
  if (!bd) return;
  bd.classList.remove("hidden");
  bd.classList.add("flex");
  const inp = document.getElementById("cmdkInput");
  if (inp) { inp.value = ""; renderCmdk(""); setTimeout(() => inp.focus(), 30); }
}
function closeCmdk() {
  const bd = document.getElementById("cmdkBackdrop");
  if (!bd) return;
  bd.classList.add("hidden");
  bd.classList.remove("flex");
}
function cmdkItems(q) {
  q = (q || "").toLowerCase().trim();
  const pages = [
    ["home", "Home"], ["explore", "Explore Ideas"], ["teammates", "Find Teammates"],
    ["connections", "Connections"], ["workspaces", "Workspaces"], ["hackathons", "Hackathons"],
    ["challenges", "Streak Challenge"], ["dashboard", "Dashboard"], ["skill-swap", "Skill Swap"],
    ["demo-feed", "Demo Feed"], ["incubator", "Incubator"], ["cofounder", "Co-Founder Match"], ["kudos", "Kudos Wall"]
  ].map(([v, l]) => ({ type: "page", id: v, label: l, icon: "arrowRight" }));
  const projects = (state.projects || []).map((p) => ({ type: "project", id: p.id, label: p.title, icon: "bulb" }));
  const people = (state.students || []).map((s) => ({ type: "student", id: s.id, label: s.name, icon: "user" }));
  const all = pages.concat(projects, people);
  if (!q) return pages.slice(0, 8);
  return all.filter((x) => x.label.toLowerCase().includes(q)).slice(0, 12);
}
function renderCmdk(q) {
  const el = document.getElementById("cmdkResults");
  if (!el) return;
  const items = cmdkItems(q);
  cmdkActive = 0;
  el.innerHTML = items.length
    ? items.map((it, i) => `
      <button type="button" class="cmdk-item ${i === 0 ? "active" : ""} w-full text-left px-4 py-2.5 flex items-center gap-3 hover:bg-canvas" onclick="cmdkExec('${it.type}','${it.id}')">
        <span class="text-limeu-dark">${icon(it.icon, "w-4 h-4")}</span>
        <span class="text-sm text-charcoal flex-1 truncate">${escapeHtml(it.label)}</span>
        <span class="text-[10px] text-muted uppercase">${it.type}</span>
      </button>`).join("")
    : '<div class="text-xs text-muted py-6 text-center">No results.</div>';
}
function cmdkKey(e) {
  const items = document.querySelectorAll("#cmdkResults .cmdk-item");
  if (!items.length) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    cmdkActive = (cmdkActive + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items.forEach((it, i) => it.classList.toggle("active", i === cmdkActive));
    items[cmdkActive].scrollIntoView({ block: "nearest" });
  } else if (e.key === "Enter") {
    e.preventDefault();
    items[cmdkActive].click();
  }
}
function cmdkExec(type, id) {
  closeCmdk();
  if (type === "page") navigateTo(id);
  else if (type === "project") openProjectModal(id);
  else if (type === "student") openStudentModal(id);
}

/* --------------------------------------------------------------- idea polls */

async function voteIdea(projId) {
  if (!state.user) return;
  try {
    const voted = await API.toggleIdeaVote(projId, state.user.id);
    showToast(voted ? "Upvoted! Your vote counts." : "Vote removed.");
    if (state.currentView === "explore") renderMarketplace();
    else if (state.currentView === "home") renderHome();
  } catch (err) { toastError(err); }
}

/* --------------------------------------------------------------- availability + focus */

async function renderAvailability(active) {
  const el = document.getElementById("availabilityBox");
  if (!el) return;
  try {
    const slots = await API.listTeamSlots(active.id);
    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    let grid = "";
    for (let d = 0; d < 7; d++) {
      const inDay = slots.filter((s) => s.day === d);
      const hours = Array.from({ length: 24 }, (_, h) => inDay.some((s) => h >= s.start_hour && h < s.end_hour));
      grid += `<div class="flex items-center gap-1"><span class="w-8 text-[10px] text-muted">${days[d]}</span><div class="flex gap-0.5 flex-1">`;
      grid += hours.map((on) => `<div class="flex-1 h-4 rounded-sm ${on ? "bg-limeu" : "bg-gray-100"}" title="${days[d]}"></div>`).join("");
      grid += `</div></div>`;
    }
    el.innerHTML = `
      <div class="bg-white rounded-2xl border border-gray-200 p-4">
        <div class="flex items-center justify-between mb-3">
          <h3 class="text-xs font-bold uppercase tracking-wider text-muted">Team Availability</h3>
          <button type="button" onclick="openSlotModal('${active.id}')" class="text-[11px] font-bold text-limeu-dark">+ Add my free time</button>
        </div>
        <div class="space-y-1">${grid}</div>
      </div>`;
  } catch (err) { }
}

async function openSlotModal(projId) {
  if (!state.user) return;
  openModal(`
    <div class="flex items-start justify-between mb-4"><h2 class="text-lg font-black text-charcoal">Add Free Time</h2><button type="button" onclick="closeModal()" class="p-1.5 rounded-full hover:bg-canvas text-muted">${icon("close", "w-4 h-4")}</button></div>
    <form onsubmit="submitSlot(event,'${projId}')" class="space-y-4 text-sm">
      <div><label class="block text-xs font-bold uppercase text-muted mb-1">Day</label><select id="slotDay" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200">${["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"].map((d,i)=>`<option value="${i}">${d}</option>`).join("")}</select></div>
      <div class="grid grid-cols-2 gap-3"><div><label class="block text-xs font-bold uppercase text-muted mb-1">From (hour)</label><input id="slotStart" type="number" min="0" max="23" value="9" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200"/></div><div><label class="block text-xs font-bold uppercase text-muted mb-1">To (hour)</label><input id="slotEnd" type="number" min="1" max="24" value="17" class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200"/></div></div>
      <div class="flex justify-end gap-2 pt-2"><button type="button" onclick="closeModal()" class="px-5 py-2.5 rounded-full border border-gray-300 text-xs font-semibold">Cancel</button><button type="submit" class="px-6 py-2.5 rounded-full bg-charcoal text-white text-xs font-semibold">Save</button></div>
    </form>`);
}
async function submitSlot(e, projId) {
  e.preventDefault();
  const day = Number((document.getElementById("slotDay")||{}).value);
  const start = Number((document.getElementById("slotStart")||{}).value);
  const end = Number((document.getElementById("slotEnd")||{}).value);
  try { await API.addTeamSlot(projId, state.user.id, day, start, end); closeModal(); renderAvailability({ id: projId }); showToast("Free time added"); }
  catch (err) { toastError(err); }
}

async function renderFocusPresence(active) {
  const el = document.getElementById("focusPresence");
  if (!el) return;
  try {
    const sessions = await API.listFocusSessions(active.id);
    const focusers = sessions.filter((s) => s.status === "focus");
    el.innerHTML = `
      <div class="bg-white rounded-2xl border border-gray-200 p-4">
        <h3 class="text-xs font-bold uppercase tracking-wider text-muted mb-3">Focus Room</h3>
        <div class="flex items-center gap-2 mb-3">
          <button type="button" onclick="setFocus('focus','${active.id}')" class="flex-1 py-2 rounded-xl bg-charcoal text-white text-xs font-bold">Start Focus</button>
          <button type="button" onclick="setFocus('break','${active.id}')" class="px-3 py-2 rounded-xl bg-canvas border border-gray-200 text-xs font-bold">Break</button>
          <button type="button" onclick="setFocus('idle','${active.id}')" class="px-3 py-2 rounded-xl bg-canvas border border-gray-200 text-xs font-bold">Stop</button>
        </div>
        <div class="text-[11px] text-muted">${focusers.length ? "In focus: " + focusers.map((f) => escapeHtml(f.profiles?.name || "Member")).join(", ") : "No one focusing right now."}</div>
      </div>`;
  } catch (err) { }
}
async function setFocus(status, projId) {
  if (!state.user) return;
  try { await API.setFocusStatus(projId, state.user.id, status); renderFocusPresence({ id: projId }); showToast(status === "focus" ? "Focus session started" : status === "break" ? "On break" : "Stopped"); }
  catch (err) { toastError(err); }
}

/* --------------------------------------------------------------- gantt timeline */

function renderGantt(project) {
  const tasks = (project.tasks || []).filter((t) => t.due_date);
  if (!tasks.length) return '<div class="text-xs text-muted py-4 text-center">No dated tasks to chart.</div>';
  const sorted = tasks.slice().sort((a, b) => new Date(a.due_date) - new Date(b.due_date));
  const dates = sorted.map((t) => new Date(t.due_date).getTime());
  const min = Math.min.apply(null, dates), max = Math.max.apply(null, dates);
  const span = Math.max(1, max - min);
  return `<div class="space-y-2">${sorted.map((t) => {
    const pct = Math.round(((new Date(t.due_date).getTime() - min) / span) * 100);
    const color = t.status === "Done" ? "bg-emerald-500" : t.status === "In Progress" ? "bg-limeu" : "bg-gray-300";
    return `<div class="flex items-center gap-2"><span class="w-32 text-[11px] text-charcoal truncate">${escapeHtml(t.title)}</span><div class="flex-1 h-3 rounded-full bg-gray-100 relative"><div class="absolute top-0 h-3 w-3 rounded-full ${color}" style="left:${pct}%"></div></div><span class="w-16 text-[10px] text-muted text-right">${new Date(t.due_date).toLocaleDateString()}</span></div>`;
  }).join("")}</div>`;
}

/* --------------------------------------------------------------- export activity */

function exportMyActivity() {
  if (!state.user) return;
  const data = {
    exported_at: new Date().toISOString(),
    user: { name: state.user.name, college: state.user.college, skills: state.user.skills },
    projects: state.projects.filter((p) => p.creatorId === state.user.id || (p.memberIds || []).includes(state.user.id)).map((p) => ({ title: p.title, role: p.creatorId === state.user.id ? "creator" : "member", status: p.completed ? "completed" : "active" })),
    saved: state.savedIds.length,
    connections: (state.connections || []).length
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "collabu-my-activity.json";
  a.click();
  URL.revokeObjectURL(a.href);
  showToast("Activity exported");
}

/* --------------------------------------------------------------- public project deep link */

async function openPublicProject() {
  const m = (window.location.hash || "").match(/^#project\/(.+)$/);
  if (!m) return;
  const id = decodeURIComponent(m[1]);
  try {
    const raw = await API.getProjectById ? await API.getProjectById(id) : null;
    let p = state.projects.find((x) => x.id === id) || raw;
    if (!p) return;
    openModal(`
      <div class="flex items-start justify-between mb-4">
        <div><h2 class="text-xl font-black text-charcoal">${escapeHtml(p.title)}</h2><p class="text-xs text-muted">${escapeHtml(p.college || "")}</p></div>
        <button type="button" onclick="closeModal()" class="p-1.5 rounded-full hover:bg-canvas text-muted">${icon("close","w-4 h-4")}</button>
      </div>
      <p class="text-sm text-charcoal mb-3">${escapeHtml(p.tagline || "")}</p>
      <p class="text-xs text-muted mb-4">${escapeHtml(p.description || "")}</p>
      <div class="flex flex-wrap gap-1.5 mb-4">${(p.skills || []).map((s) => `<span class="px-2.5 py-1 rounded-full bg-canvas border border-gray-200 text-xs font-semibold">${escapeHtml(s)}</span>`).join("")}</div>
      <div class="text-center text-xs text-muted">Share this project with the QR below</div>
      <div class="flex justify-center mt-2"><img src="https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(window.location.href)}" alt="QR" class="rounded-lg border border-gray-200" /></div>`);
  } catch (err) { }
}

function shareProject(projId) {
  const url = `${window.location.origin}/#project/${projId}`;
  openModal(`
    <div class="flex items-start justify-between mb-4">
      <h2 class="text-lg font-black text-charcoal">Share Project</h2>
      <button type="button" onclick="closeModal()" class="p-1.5 rounded-full hover:bg-canvas text-muted">${icon("close","w-4 h-4")}</button>
    </div>
    <div class="flex flex-col items-center gap-4">
      <img src="https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(url)}" alt="QR" class="rounded-xl border border-gray-200" />
      <input value="${escapeHtml(url)}" readonly class="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-gray-200 text-xs text-center" onclick="this.select()" />
      <button type="button" onclick="navigator.clipboard.writeText('${url}').then(()=>showToast('Link copied'))" class="w-full py-2.5 rounded-xl bg-charcoal text-white text-xs font-semibold">Copy Link</button>
    </div>`);
}

/* --------------------------------------------------------------- lifecycle */

async function storeGithubSessionIfAny() {
  const session = window.__COLLABU_SESSION__;
  if (!session || !session.provider_token) return;
  if ((session.user.app_metadata || {}).provider !== "github") return;

  const meta = session.user.user_metadata || {};
  const login = meta.user_name || meta.preferred_username || meta.name;
  if (!login) return;

  try {
    await API.storeGithubConnection(session.user.id, {
      githubId: meta.user_id || meta.sub,
      githubLogin: login,
      avatarUrl: meta.avatar_url,
      accessToken: session.provider_token,
      tokenScope: session.provider_scope || ""
    });
    state.challenge.loaded = false;
    if (state.currentView === "challenges") loadChallenge();
  } catch (err) {
    console.warn("[CollabU] GitHub connection save failed", err);
  }
}

function ensureProfile() {
  const u = state.user;
  if (!u) return;
  if (!u.name || !u.college || !u.skills.length) {
    navigateTo("dashboard");
    showToast("Welcome! Complete your profile to unlock smart matching.");
  }
}

async function start() {
  ensureLoader();
  showLoader(true);
  try {
    await loadData();
    await storeGithubSessionIfAny();
    navigateTo(parseHash(), true);
    ensureProfile();
    checkAndAwardBadges();

    const profileMatch = (window.location.hash || "").match(/^#profile\/(.+)$/);
    if (profileMatch) {
      const id = decodeURIComponent(profileMatch[1]);
      navigateTo("teammates");
      setTimeout(() => openStudentModal(id), 300);
    }
    openPublicProject();
  } catch (err) {
    console.error("[CollabU] startup failed", err);
    showToast("Could not load your data. Verify js/config.js and your Supabase schema.");
  } finally {
    showLoader(false);
  }

  window.Realtime.subscribe({
    onChange: (table) => {
      if (table && table.indexOf("challenge_") === 0) {
        state.challenge.loaded = false;
      }
      scheduleRefresh();
    }
  });
  if (window.Push) window.Push.init().catch(() => {});
}

function stop() {
  window.Realtime.unsubscribe();
  state.user = null;
  state.projects = [];
  state.students = [];
  state.savedIds = [];
  state.applications = [];
  state.notifications = [];
  state.connections = [];
  state.challenge = { loading: false, loaded: false, connection: null, team: null, members: [], days: [], events: [] };
  state.activeWorkspaceId = null;
  state._knownMyProjectIds = new Set();
  state._initialized = false;
  showLoader(false);
}

async function signOutApp() {
  try {
    await Auth.signOut();
  } catch (err) {
    toastError(err);
  }
}

/* -------------------------------------------------------------------- boot */

function boot() {
  ensureLoader();
  initDarkMode();

  const backdrop = document.getElementById("modalBackdrop");
  if (backdrop) {
    backdrop.addEventListener("click", (e) => {
      if (e.target.id === "modalBackdrop") closeModal();
    });
  }

  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && (e.key === "k" || e.key === "K")) {
      e.preventDefault();
      const bd = document.getElementById("cmdkBackdrop");
      if (bd && bd.classList.contains("hidden")) openCmdk(); else closeCmdk();
    } else if (e.key === "Escape") {
      closeCmdk();
    }
  });

  window.addEventListener("popstate", () => {
    if (!Auth.isAuthenticated()) return;
    const view = parseHash();
    state.currentView = view;
    applyView(view);
    renderCurrentView();
  });

  Auth.init({ onEnter: start, onExit: stop });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}

/* --------------------------------------------------------- PWA registration */

if ("serviceWorker" in navigator && /^https?:$/.test(window.location.protocol)) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch((err) => {
      console.warn("[CollabU] service worker registration failed", err);
    });
  });
}

/* ------------------------------------------------- expose for inline handlers */

window.navigateTo = navigateTo;
window.filterByDomain = filterByDomain;
window.toggleMobileMenu = toggleMobileMenu;
window.toggleMoreMenu = toggleMoreMenu;
window.toggleNotifications = toggleNotifications;
window.markAllNotificationsRead = markAllNotificationsRead;
window.toggleSaveProject = toggleSaveProject;
window.openProjectModal = openProjectModal;
window.openStudentModal = openStudentModal;
window.shareProfile = shareProfile;
window.openPostIdeaModal = openPostIdeaModal;
window.openOrganizeEventModal = openOrganizeEventModal;
window.closeModal = closeModal;
window.selectWorkspace = selectWorkspace;
window.switchWorkspaceTab = switchWorkspaceTab;
window.sendWorkspaceMessage = sendWorkspaceMessage;
window.addWorkspaceTask = addWorkspaceTask;
window.cycleTaskStatus = cycleTaskStatus;
window.addWorkspaceResource = addWorkspaceResource;
window.handleJoinRequest = handleJoinRequest;
window.toggleShowcase = toggleShowcase;
window.switchHackathonTab = switchHackathonTab;
window.toggleEventRSVP = toggleEventRSVP;
window.toggleEventCompleted = toggleEventCompleted;
window.deleteEvent = deleteEvent;
window.deleteProject = deleteProject;
window.openReportModal = openReportModal;
window.submitReport = submitReport;
window.unblockUser = unblockUser;
window.connectGitHub = connectGitHub;
window.connectWithToken = connectWithToken;
window.aiCoachPitch = aiCoachPitch;
window.aiValidateIdea = aiValidateIdea;
window.aiSummarizeChat = aiSummarizeChat;
window.aiSummarizeProject = aiSummarizeProject;
window.createChallengeTeam = createChallengeTeam;
window.joinChallengeTeam = joinChallengeTeam;
window.leaveChallengeTeam = leaveChallengeTeam;
window.refreshChallenge = refreshChallenge;
window.copyInviteCode = copyInviteCode;
window.toggleCommunity = toggleCommunity;
window.connectStudent = connectStudent;
window.acceptConnectionRequest = acceptConnectionRequest;
window.declineConnectionRequest = declineConnectionRequest;
window.cancelConnectionRequest = cancelConnectionRequest;
window.removeConnection = removeConnection;
window.acceptConnection = acceptConnection;
window.declineConnection = declineConnection;
window.enablePushNotifications = enablePushNotifications;
window.inviteStudentToProj = inviteStudentToProj;
window.blockStudent = blockStudent;
window.submitApplication = submitApplication;
window.submitNewIdea = submitNewIdea;
window.submitNewEvent = submitNewEvent;
window.saveUserProfile = saveUserProfile;
window.handleAvatarChange = handleAvatarChange;
window.showToast = showToast;
window.signOutApp = signOutApp;
window.toggleDarkMode = toggleDarkMode;
window.openCmdk = openCmdk;
window.closeCmdk = closeCmdk;
window.renderCmdk = renderCmdk;
window.cmdkKey = cmdkKey;
window.cmdkExec = cmdkExec;
window.voteIdea = voteIdea;
window.shareProject = shareProject;
window.exportMyActivity = exportMyActivity;
window.openSlotModal = openSlotModal;
window.submitSlot = submitSlot;
window.setFocus = setFocus;
window.openSkillSwapModal = openSkillSwapModal;
window.submitSkillOffer = submitSkillOffer;
window.deleteSkillOffer = deleteSkillOffer;
window.toggleSkillOffer = toggleSkillOffer;
window.deleteSkillRequest = deleteSkillRequest;
window.toggleSkillRequest = toggleSkillRequest;
window.requestSkillSwap = requestSkillSwap;
window.updateSkillSwap = updateSkillSwap;
window.openDemoUploadModal = openDemoUploadModal;
window.submitDemoUpload = submitDemoUpload;
window.toggleDemoLikeUI = toggleDemoLikeUI;
window.deleteDemo = deleteDemo;
window.openIncubatorApplicationModal = openIncubatorApplicationModal;
window.submitIncubatorApplication = submitIncubatorApplication;
window.reviewIncubatorApp = reviewIncubatorApp;
window.openTaskVerificationModal = openTaskVerificationModal;
window.submitTaskVerification = submitTaskVerification;
window.openKudosModal = openKudosModal;
window.submitKudos = submitKudos;
window.deleteKudosNote = deleteKudosNote;
window.generatePitchDeck = generatePitchDeck;