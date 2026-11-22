"use strict";
/**
 * EME Studio - Projects Manager & Home Dashboard
 * Handles project listing, switching, creation, duplication, deletion, and importing.
 */
(() => {
  const $ = (id) => document.getElementById(id);
  const escape = (s) =>
    String(s ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
          c
        ],
    );

  const state = {
    projects: [],
    activeId: null,
    filter: "all",
    search: "",
    viewMode: "grid",
    deleteTargetId: null,
  };

  async function fetchProjects() {
    try {
      const data = await window.api("projects");
      state.projects = data.projects || [];
      state.activeId = data.activeId;
      render();
    } catch (e) {
      window.toast?.("Failed to load projects: " + e.message);
    }
  }

  function formatDuration(sec) {
    if (!Number.isFinite(sec)) return "00:00";
    const m = Math.floor(sec / 60);
    const s = (sec % 60).toFixed(1);
    return `${String(m).padStart(2, "0")}:${s.padStart(4, "0")}`;
  }

  function formatTimeAgo(isoString) {
    if (!isoString) return "";
    const diff = (Date.now() - new Date(isoString).getTime()) / 1000;
    if (diff < 60) return "Just now";
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return new Date(isoString).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
  }

  function getFilteredProjects() {
    return state.projects.filter((p) => {
      // Search filter
      if (state.search) {
        const q = state.search.toLowerCase();
        const matchTitle = p.title?.toLowerCase().includes(q);
        const matchAr = p.canvas?.aspectRatio?.toLowerCase().includes(q);
        const matchRes = `${p.canvas?.width}x${p.canvas?.height}`.includes(q);
        if (!matchTitle && !matchAr && !matchRes) return false;
      }
      // Tab filter
      if (state.filter === "active") return p.active;
      if (state.filter === "16:9") return p.canvas?.aspectRatio === "16:9";
      if (state.filter === "9:16") return p.canvas?.aspectRatio === "9:16";
      if (state.filter === "1:1") return p.canvas?.aspectRatio === "1:1";
      return true;
    });
  }

  function render() {
    const list = getFilteredProjects();
    const grid = $("projects-grid");
    const empty = $("projects-empty");
    const totalCount = $("projects-total-count");

    if (totalCount) totalCount.textContent = state.projects.length;

    // Active project title indicator in topbar
    const activeProject = state.projects.find((p) => p.active);
    if (activeProject && $("project-name")) {
      $("project-name").textContent = activeProject.title;
    }

    if (!list.length) {
      if (grid) grid.innerHTML = "";
      if (empty) empty.hidden = false;
      return;
    }

    if (empty) empty.hidden = true;
    if (!grid) return;

    grid.className = state.viewMode === "list" ? "projects-grid list-mode" : "projects-grid";

    grid.innerHTML = list
      .map((p) => {
        const ar = p.canvas?.aspectRatio || "16:9";
        const arClass =
          ar === "9:16"
            ? "ar-vertical"
            : ar === "1:1"
              ? "ar-square"
              : "ar-landscape";
        const isCurrent = p.active || p.id === state.activeId;
        const dur = formatDuration(p.timebase?.durationSeconds || 0);
        const bg = p.canvas?.backgroundColor || "#121212";
        const timeAgo = formatTimeAgo(p.updatedAt);
        const fps = p.timebase?.fpsVal || 30;

        return `
        <article class="project-card ${isCurrent ? "is-active" : ""}" data-project-id="${escape(p.id)}">
          <div class="card-preview-wrap ${arClass}">
            <div class="card-preview-slate" style="background-color: ${escape(bg)}">
              <div class="slate-grid-bg"></div>
              <div class="slate-center">
                <span class="slate-icon">🎬</span>
                <span class="slate-aspect">${escape(ar)}</span>
              </div>
              ${
                isCurrent
                  ? `<div class="active-badge" title="Active in Timeline">
                      <span class="pulse-dot"></span> CURRENT ACTIVE
                     </div>`
                  : ""
              }
              <div class="slate-badges-top">
                <span class="format-badge">${p.canvas?.width} × ${p.canvas?.height}</span>
              </div>
              <div class="slate-badges-bottom">
                <span class="duration-badge">${dur}</span>
                <span class="fps-badge">${fps} fps</span>
              </div>
            </div>
          </div>
          <div class="card-content">
            <div class="card-header-row">
              <h3 class="project-card-title" title="${escape(p.title)}">${escape(p.title)}</h3>
            </div>
            <div class="project-meta-pills">
              <span class="meta-pill" title="Clips count">${p.clipsCount} ${p.clipsCount === 1 ? "clip" : "clips"}</span>
              <span class="meta-pill" title="Tracks count">${p.tracksCount} ${p.tracksCount === 1 ? "track" : "tracks"}</span>
              <span class="meta-pill" title="Media assets">${p.assetsCount} ${p.assetsCount === 1 ? "asset" : "assets"}</span>
              <span class="meta-pill rev-pill" title="Project revision">Rev ${p.revision}</span>
            </div>
            <div class="card-footer">
              <span class="updated-time muted small">${timeAgo ? `Saved ${timeAgo}` : "Saved locally"}</span>
              <div class="card-actions">
                <button class="open-proj-btn ${isCurrent ? "primary" : "quiet"}" data-open="${escape(p.id)}" type="button" title="Open timeline">
                  ${isCurrent ? "Edit Timeline ↗" : "Open ↗"}
                </button>
                <div class="card-more-menu">
                  <button class="icon-button duplicate-proj-btn" data-dup="${escape(p.id)}" type="button" title="Duplicate project">
                    <svg class="icon"><use href="#i-copy" /></svg>
                  </button>
                  <a class="icon-button download-proj-btn" href="/api/projects/download/${encodeURIComponent(p.id)}" title="Download project JSON" download>
                    <svg class="icon"><use href="#i-download" /></svg>
                  </a>
                  <button class="icon-button delete-proj-btn" data-del="${escape(p.id)}" type="button" title="Delete project" ${state.projects.length <= 1 ? "disabled" : ""}>
                    <svg class="icon"><use href="#i-trash" /></svg>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </article>`;
      })
      .join("");

    // Attach card event listeners
    grid.querySelectorAll("[data-open]").forEach((btn) => {
      btn.onclick = () => showEditor(btn.dataset.open);
    });
    grid.querySelectorAll("[data-dup]").forEach((btn) => {
      btn.onclick = () => duplicateProject(btn.dataset.dup);
    });
    grid.querySelectorAll("[data-del]").forEach((btn) => {
      btn.onclick = () => confirmDeleteProject(btn.dataset.del);
    });
    // Clicking the slate opens the project directly
    grid.querySelectorAll(".card-preview-wrap").forEach((wrap) => {
      wrap.onclick = () => {
        const card = wrap.closest("[data-project-id]");
        if (card) showEditor(card.dataset.projectId);
      };
    });
  }

  async function showHome() {
    window.emePlayback?.pause();
    const homeView = $("home-view");
    const editorView = $("editor-view");
    if (homeView) homeView.hidden = false;
    if (editorView) editorView.hidden = true;

    // Update active state on nav buttons
    if ($("nav-home-btn")) $("nav-home-btn").classList.add("selected");

    window.location.hash = "projects";
    await fetchProjects();
  }

  async function showEditor(projectId) {
    if (projectId && projectId !== state.activeId) {
      try {
        await window.api("projects/switch", { projectId });
        state.activeId = projectId;
      } catch (e) {
        window.toast?.("Failed to switch project: " + e.message);
        return;
      }
    }

    const homeView = $("home-view");
    const editorView = $("editor-view");
    if (homeView) homeView.hidden = true;
    if (editorView) editorView.hidden = false;

    if ($("nav-home-btn")) $("nav-home-btn").classList.remove("selected");

    window.location.hash = "editor";

    // Fit viewer and refresh timeline
    window.emeEditor?.fitViewer?.();
    if (window.refresh) await window.refresh();
  }

  async function createProject(params) {
    try {
      const res = await window.api("projects/create", params);
      window.toast?.(`Created project “${res.project.title}”`);
      await fetchProjects();
      await showEditor(res.project.id);
    } catch (e) {
      window.toast?.("Failed to create project: " + e.message);
    }
  }

  async function duplicateProject(projectId) {
    try {
      const res = await window.api("projects/duplicate", { projectId });
      window.toast?.(`Duplicated project “${res.project.title}”`);
      await fetchProjects();
    } catch (e) {
      window.toast?.("Failed to duplicate: " + e.message);
    }
  }

  function confirmDeleteProject(projectId) {
    const proj = state.projects.find((p) => p.id === projectId);
    if (!proj) return;
    state.deleteTargetId = projectId;
    const nameEl = $("delete-proj-name");
    if (nameEl) nameEl.textContent = proj.title;
    const dialog = $("delete-project-dialog");
    if (dialog?.showModal) dialog.showModal();
  }

  async function executeDelete() {
    if (!state.deleteTargetId) return;
    try {
      await window.api("projects/delete", { projectId: state.deleteTargetId });
      window.toast?.("Project deleted.");
      state.deleteTargetId = null;
      $("delete-project-dialog")?.close();
      await fetchProjects();
    } catch (e) {
      window.toast?.("Failed to delete project: " + e.message);
    }
  }

  async function importProjectFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const json = JSON.parse(text);
      const res = await window.api("projects/import", json);
      window.toast?.(`Imported project “${res.project.title}”`);
      await fetchProjects();
      await showEditor(res.project.id);
    } catch (e) {
      window.toast?.("Failed to import project: " + e.message);
    }
  }

  function init() {
    // Navigation triggers
    $("nav-brand-home")?.addEventListener("click", (e) => {
      e.preventDefault();
      showHome();
    });
    $("nav-home-btn")?.addEventListener("click", () => {
      showHome();
    });
    $("switch-project-btn")?.addEventListener("click", () => {
      showHome();
    });
    $("home-resume-btn")?.addEventListener("click", () => {
      showEditor(state.activeId);
    });

    // New project triggers
    $("home-new-project-btn")?.addEventListener("click", () => {
      const dialog = $("new-project-dialog");
      if (dialog?.showModal) dialog.showModal();
    });
    $("empty-create-btn")?.addEventListener("click", () => {
      const dialog = $("new-project-dialog");
      if (dialog?.showModal) dialog.showModal();
    });

    // Preset cards triggers
    document.querySelectorAll("[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const preset = btn.dataset.preset;
        let width = 1920,
          height = 1080,
          fps = 30,
          durationSeconds = 12,
          title = "New Sequence";
        if (preset === "landscape") {
          title = "Landscape 1080p Sequence";
          width = 1920;
          height = 1080;
        } else if (preset === "vertical") {
          title = "Reel / TikTok 9:16 Sequence";
          width = 1080;
          height = 1920;
          durationSeconds = 15;
        } else if (preset === "square") {
          title = "Square Social 1:1 Sequence";
          width = 1080;
          height = 1080;
        } else if (preset === "cinema") {
          title = "Cinematic 4K Sequence";
          width = 3840;
          height = 2160;
          fps = 24;
          durationSeconds = 24;
        }
        createProject({ title, width, height, fps, durationSeconds });
      });
    });

    // Search and filters
    $("projects-search-input")?.addEventListener("input", (e) => {
      state.search = e.target.value.trim();
      render();
    });

    document.querySelectorAll(".projects-filter-tabs .filter-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        document.querySelectorAll(".projects-filter-tabs .filter-tab").forEach((t) =>
          t.classList.remove("active"),
        );
        tab.classList.add("active");
        state.filter = tab.dataset.filter || "all";
        render();
      });
    });

    // View mode toggle
    $("projects-view-grid")?.addEventListener("click", () => {
      state.viewMode = "grid";
      $("projects-view-grid")?.classList.add("selected");
      $("projects-view-list")?.classList.remove("selected");
      render();
    });
    $("projects-view-list")?.addEventListener("click", () => {
      state.viewMode = "list";
      $("projects-view-list")?.classList.add("selected");
      $("projects-view-grid")?.classList.remove("selected");
      render();
    });

    // Import file picker
    const importInput = $("import-proj-file");
    $("home-import-project-btn")?.addEventListener("click", () => {
      importInput?.click();
    });
    importInput?.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (file) importProjectFile(file);
      importInput.value = "";
    });

    // Modal format selection
    const formatSelect = $("new-proj-format");
    formatSelect?.addEventListener("change", () => {
      const customRow = $("custom-dimensions-row");
      if (customRow) customRow.hidden = formatSelect.value !== "custom";
    });

    // New project modal submission
    $("new-project-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const title = $("new-proj-title")?.value || "New Sequence";
      const format = $("new-proj-format")?.value || "1920x1080";
      let width = 1920,
        height = 1080;
      if (format === "custom") {
        width = Number($("new-proj-width")?.value) || 1920;
        height = Number($("new-proj-height")?.value) || 1080;
      } else {
        const [w, h] = format.split("x").map(Number);
        if (w && h) {
          width = w;
          height = h;
        }
      }
      const fps = Number($("new-proj-fps")?.value) || 30;
      const durationSeconds = Number($("new-proj-duration")?.value) || 12;

      createProject({ title, width, height, fps, durationSeconds });
      $("new-project-dialog")?.close();
    });

    // Delete confirmation
    $("confirm-delete-proj-btn")?.addEventListener("click", executeDelete);

    // Hash change handler
    window.addEventListener("hashchange", () => {
      if (window.location.hash === "#editor") {
        showEditor();
      } else {
        showHome();
      }
    });

    // Initial view routing: If URL has #editor, show editor; otherwise default to Home Screen!
    if (window.location.hash === "#editor") {
      showEditor();
    } else {
      showHome();
    }
  }

  window.emeProjects = {
    init,
    showHome,
    showEditor,
    fetchProjects,
    createProject,
    duplicateProject,
    deleteProject,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
