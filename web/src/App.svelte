<script lang="ts">
  import Loader from "@lucide/svelte/icons/loader";
  import Menu from "@lucide/svelte/icons/menu";
  import PanelLeftClose from "@lucide/svelte/icons/panel-left-close";
  import PanelLeftOpen from "@lucide/svelte/icons/panel-left-open";
  import Plus from "@lucide/svelte/icons/plus";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
  import AiCleanupDialog from "$lib/components/explorer/AiCleanupDialog.svelte";
  import AddMemoryDialog from "$lib/components/explorer/AddMemoryDialog.svelte";
  import ProjectView from "$lib/components/explorer/ProjectView.svelte";
  import AppSidebar from "$lib/components/explorer/AppSidebar.svelte";
  import EditMemoryDialog from "$lib/components/explorer/EditMemoryDialog.svelte";
  import SkillDialog from "$lib/components/explorer/SkillDialog.svelte";
  import TrashDialog from "$lib/components/explorer/TrashDialog.svelte";
  import Alert from "$lib/components/ui/alert.svelte";
  import AlertDescription from "$lib/components/ui/alert-description.svelte";
  import Button from "$lib/components/ui/button.svelte";
  import { onMount, untrack } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import SearchInput from "$lib/components/ui/search-input.svelte";
  import ToastStack from "$lib/components/ui/toast-stack.svelte";
  import ConfirmDialog from "$lib/components/ui/confirm-dialog.svelte";
  import { cycleLanguage, getLanguage } from "$lib/i18n";
  import { setI18nContext } from "$lib/i18n/context.svelte";
  import { getDisplayedMemoryCount } from "$lib/memory-count";
  import { initRouter, navigate, ROUTES, shouldHandleSpaClick } from "$lib/router";
  import { createRouter } from "$lib/router.svelte";
  import { createMemoriesExplorer } from "$lib/stores/memories-explorer.svelte";
  import { createSkillsStore } from "$lib/stores/skills.svelte";
  import { createMarkdownVaultStore } from "$lib/stores/markdown-vault.svelte";
  import { createStatsStore } from "$lib/stores/stats.svelte";
  import { createUserProfile } from "$lib/stores/user-profile.svelte";
  import { fetchAPI, toastApiResult } from "$lib/api";
  import {
    GAP,
    GAP_LOOSE,
    HEADER_GUTTER,
    ICON,
    ICON_SM,
    META_CHIP,
    PAGE_SHELL,
    PAGE_TOOLBAR,
  } from "$lib/ui/styles";
  import { cn } from "$lib/utils";

  const SIDEBAR_COLLAPSED_KEY = "opencode-mem-sidebar-collapsed";

  function readCollapsed(): boolean {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  }

  const i18n = setI18nContext();
  const router = createRouter();
  const explorer = createMemoriesExplorer(() => router.view === "project");
  const profile = createUserProfile();
  const skills = createSkillsStore();
  const markdownVault = createMarkdownVaultStore();
  const stats = createStatsStore();

  const desktop = new MediaQuery("(min-width: 48rem)");
  let menuButton: HTMLDivElement;
  let sidebarOpen = $state(false);
  let sidebarCollapsed = $state(readCollapsed());
  let langLabel = $state(getLanguage().toUpperCase());
  $effect(() => {
    if (desktop.current) sidebarOpen = false;
  });

  function toggleDrawer(open: boolean) {
    sidebarOpen = open;
    if (!open) queueMicrotask(() => menuButton.querySelector<HTMLButtonElement>("button")?.focus());
  }

  let headerScrolled = $state(false);

  const pageTitle = $derived(
    router.view === "project"
      ? i18n.t("tab-project")
      : router.view === "skills"
        ? i18n.t("tab-skills")
        : router.view === "markdown"
          ? i18n.t("tab-markdown")
          : router.view === "stats"
            ? i18n.t("tab-stats")
            : router.view === "model"
              ? i18n.t("tab-model")
              : i18n.t("tab-profile")
  );

  $effect(() => {
    const onScroll = () => {
      headerScrolled = window.scrollY > 8;
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  });

  $effect(() => {
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, sidebarCollapsed ? "1" : "0");
    } catch {
      /* ignore */
    }
  });

  onMount(() => {
    void explorer.loadTags();
    void explorer.maintenance.checkMigrationStatus();
    void explorer.checkAuthWarning();
    // Sidebar visibility needs vault status even on a non-vault landing page.
    if (router.view !== "markdown") void markdownVault.loadStatus();
    return initRouter();
  });

  $effect(() => {
    const view = router.view;
    // Only navigation should trigger a load, not changes to the stores it reads.
    untrack(() => {
      if (view === "profile" && !profile.loadingProfile) void profile.loadUserProfile();
      if (view === "skills" && !skills.loading) void skills.loadSkills();
      if (view === "markdown" && !markdownVault.loading) void markdownVault.loadStatus();
      if (view === "stats" && !stats.loading) void stats.loadStats();
    });
    if (view !== "project") return;

    let timer: ReturnType<typeof setInterval> | undefined;
    let entering = true;
    const syncPolling = () => {
      clearInterval(timer);
      if (document.hidden) return;
      void explorer.refreshProject(entering);
      entering = false;
      timer = setInterval(() => void explorer.refreshProject(), 30000);
    };
    untrack(syncPolling);
    document.addEventListener("visibilitychange", syncPolling);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", syncPolling);
    };
  });

  async function onLangToggle() {
    langLabel = (await cycleLanguage()).toUpperCase();
  }

  async function openMarkdownFile(file: { id: string }) {
    const result = await fetchAPI<{
      id: string;
      content: string;
      type?: string;
      tags?: string[];
    }>(`/api/v2/memories/${encodeURIComponent(file.id)}`);
    if (!result.success || !result.data) {
      await toastApiResult(result, { failKey: "markdown-open-fail" });
      return;
    }
    explorer.editor.openEditWithData({
      id: result.data.id,
      content: result.data.content,
      type: result.data.type,
      tags: result.data.tags,
    });
  }

  async function deleteMarkdownFile(id: string) {
    const changed = await explorer.deleteMemory(id, false);
    if (changed && router.view === "markdown") void markdownVault.loadStatus();
  }

  async function addMemoryFromUi(event?: Event) {
    const changed = await explorer.editor.addMemory(event);
    if (changed && router.view === "markdown") void markdownVault.loadStatus();
  }

  async function saveMarkdownAwareEdit(content: string, nextTags?: string[], nextType?: string) {
    const changed = await explorer.editor.saveEdit(content, nextTags, nextType);
    if (changed && router.view === "markdown") void markdownVault.loadStatus();
  }

  function onHomeClick(event: MouseEvent) {
    if (!shouldHandleSpaClick(event)) return;
    event.preventDefault();
    navigate(ROUTES.home);
  }
</script>

{#snippet reloadView()}
  <Button onclick={() => window.location.reload()}>{i18n.t("btn-refresh")}</Button>
{/snippet}

<ToastStack />
<ConfirmDialog />

<div class="flex min-h-svh bg-background text-foreground">
  <AppSidebar
    open={sidebarOpen}
    collapsed={sidebarCollapsed}
    onOpenChange={toggleDrawer}
    currentView={router.view}
    brand={i18n.t("brand")}
    projectLabel={i18n.t("tab-project")}
    profileLabel={i18n.t("tab-profile")}
    skillsLabel={i18n.t("tab-skills")}
    markdownLabel={i18n.t("tab-markdown")}
    statsLabel={i18n.t("tab-stats")}
    modelLabel={i18n.t("tab-model")}
    showMarkdown={markdownVault.enabled}
    {langLabel}
    languageLabel={i18n.t("nav-language")}
    themeLabel={i18n.t("nav-theme")}
    closeLabel={i18n.t("nav-close")}
    {onLangToggle}
  />
  <!-- Desktop spacer: sidebar is fixed and out of flow -->
  <div
    class={cn(
      "hidden shrink-0 transition-[width] duration-200 md:block",
      sidebarCollapsed ? "w-16" : "w-64"
    )}
    aria-hidden="true"
  ></div>

  <div class="flex min-w-0 flex-1 flex-col" inert={sidebarOpen && !desktop.current}>
    <header
      class={cn(
        "fixed top-0 inset-e-0 z-30 flex h-14 items-center border-b transition-[background-color,border-color,backdrop-filter,inset-inline-start] duration-200",
        "inset-s-0",
        sidebarCollapsed ? "md:inset-s-16" : "md:inset-s-64",
        headerScrolled
          ? "border-border/40 bg-background/55 backdrop-blur-xl"
          : "border-border bg-background/95 backdrop-blur-md"
      )}
    >
      <div bind:this={menuButton} class={`flex w-full items-center ${GAP_LOOSE} ${HEADER_GUTTER}`}>
        <Button
          variant="ghost"
          size="icon"
          class="md:hidden shrink-0"
          onclick={() => toggleDrawer(true)}
          aria-expanded={sidebarOpen}
          aria-controls="app-sidebar"
          aria-label={i18n.t("nav-menu")}
        >
          <Menu class={ICON} aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          class="hidden md:inline-flex shrink-0"
          onclick={() => (sidebarCollapsed = !sidebarCollapsed)}
          aria-label={sidebarCollapsed ? i18n.t("nav-expand") : i18n.t("nav-collapse")}
          title={sidebarCollapsed ? i18n.t("nav-expand") : i18n.t("nav-collapse")}
          aria-expanded={!sidebarCollapsed}
        >
          {#if sidebarCollapsed}
            <PanelLeftOpen class={ICON} aria-hidden="true" />
          {:else}
            <PanelLeftClose class={ICON} aria-hidden="true" />
          {/if}
        </Button>
        <h1 class="min-w-0 flex-1 truncate text-xl font-bold tracking-tight text-foreground-bright">
          <a
            href={ROUTES.home}
            class="hover:opacity-90 md:pointer-events-none"
            onclick={onHomeClick}
          >
            {pageTitle}
          </a>
        </h1>
        {#if router.view === "project"}
          <div class={cn("flex shrink-0 items-center text-xs text-muted-foreground", GAP)}>
            <span class={META_CHIP}>
              {i18n.t("text-total", {
                count: getDisplayedMemoryCount(
                  explorer.isSearching,
                  explorer.totalItems,
                  explorer.statsTotal,
                  explorer.selectedTags.length > 0
                ),
              })}
            </span>
            {#if explorer.refreshing}
              <Loader class={cn(ICON_SM, "animate-spin")} aria-hidden="true" />
            {/if}
          </div>
        {:else if router.view === "skills"}
          <span class={META_CHIP}>
            {i18n.t("text-total", {
              count: skills.isSearching ? skills.filteredSkills.length : skills.skills.length,
            })}
          </span>
        {:else if router.view === "markdown" && markdownVault.enabled}
          <span class={META_CHIP}>
            {i18n.t("text-total", {
              count: markdownVault.isSearching
                ? markdownVault.filteredFiles.length
                : (markdownVault.status?.fileCount ?? 0),
            })}
          </span>
        {/if}
      </div>
    </header>
    <div class="h-14 shrink-0" aria-hidden="true"></div>

    <div class={PAGE_SHELL}>
      {#if explorer.showAuthWarning}
        <Alert variant="destructive">
          <TriangleAlert aria-hidden="true" />
          <AlertDescription>{i18n.t("auth-warning-text")}</AlertDescription>
        </Alert>
      {/if}

      {#if router.view === "project"}
        <ProjectView {explorer} />
      {:else if router.view === "skills"}
        <div class={PAGE_TOOLBAR}>
          <div class={cn("flex w-full min-w-0 items-center", GAP)}>
            <div class="flex min-w-0 flex-1 justify-center px-1">
              <SearchInput
                id="skills-search-input"
                class="w-full max-w-xl"
                placeholder={i18n.t("placeholder-search-skills")}
                bind:value={skills.searchInput}
                showClear={skills.isSearching}
                onClear={skills.clearSearch}
              />
            </div>
            <div class={cn("flex shrink-0 items-center", GAP)}>
              <Button
                variant="default"
                size="icon"
                aria-label={i18n.t("btn-add-skill")}
                title={i18n.t("btn-add-skill")}
                onclick={skills.openCreate}
              >
                <Plus class={ICON} aria-hidden="true" />
              </Button>
            </div>
          </div>
        </div>
        {#await import("$lib/components/explorer/SkillsView.svelte")}
          {i18n.t("loading-init")}
        {:then { default: SkillsView }}
          <SkillsView
            skills={skills.skills}
            filtered={skills.filteredSkills}
            loading={skills.loading}
            onEdit={skills.openEdit}
            onDelete={skills.deleteSkill}
          />
        {:catch}
          {@render reloadView()}
        {/await}
      {:else if router.view === "markdown"}
        <div class={PAGE_TOOLBAR}>
          <div class={cn("flex w-full min-w-0 items-center", GAP)}>
            <div class="flex min-w-0 flex-1 justify-center px-1">
              <SearchInput
                id="markdown-search-input"
                class="w-full max-w-xl"
                placeholder={i18n.t("placeholder-search-markdown")}
                bind:value={markdownVault.searchInput}
                showClear={markdownVault.isSearching}
                onClear={markdownVault.clearSearch}
              />
            </div>
            <div class={cn("flex shrink-0 items-center", GAP)}>
              <Button
                variant="default"
                size="icon"
                aria-label={i18n.t("btn-add-markdown")}
                title={i18n.t("btn-add-markdown")}
                onclick={() => (explorer.editor.addOpen = true)}
              >
                <Plus class={ICON} aria-hidden="true" />
              </Button>
            </div>
          </div>
        </div>
        {#await import("$lib/components/explorer/MarkdownVaultView.svelte")}
          {i18n.t("loading-init")}
        {:then { default: MarkdownVaultView }}
          <MarkdownVaultView
            status={markdownVault.status}
            filtered={markdownVault.filteredFiles}
            loading={markdownVault.loading}
            reindexing={markdownVault.reindexing}
            error={markdownVault.error}
            isSearching={markdownVault.isSearching}
            onReindex={markdownVault.reindex}
            onEdit={openMarkdownFile}
            onDelete={deleteMarkdownFile}
          />
        {:catch}
          {@render reloadView()}
        {/await}
      {:else if router.view === "stats"}
        {#await import("$lib/components/explorer/StatsView.svelte")}
          {i18n.t("loading-init")}
        {:then { default: StatsView }}
          <StatsView
            data={stats.data}
            loading={stats.loading}
            error={stats.error}
            onRefresh={stats.loadStats}
          />
        {:catch}
          {@render reloadView()}
        {/await}
      {:else if router.view === "model"}
        {#await import("$lib/components/explorer/ModelSettingsView.svelte")}
          {i18n.t("loading-init")}
        {:then { default: ModelSettingsView }}
          <ModelSettingsView />
        {:catch}
          {@render reloadView()}
        {/await}
      {:else}
        {#await import("$lib/components/explorer/ProfileView.svelte")}
          {i18n.t("loading-init")}
        {:then { default: ProfileView }}
          <ProfileView
            profile={profile.userProfile}
            loading={profile.loadingProfile}
            onRefresh={profile.refreshProfile}
            onSaved={profile.loadUserProfile}
            onCleanup={() => (profile.aiCleanupOpen = true)}
          />
        {:catch}
          {@render reloadView()}
        {/await}
      {/if}
    </div>
  </div>
</div>

<SkillDialog
  bind:open={skills.dialogOpen}
  editing={skills.editingId !== null}
  bind:draft={skills.draft}
  onOpenChange={(open) => (skills.dialogOpen = open)}
  onSave={skills.saveSkill}
/>

<AddMemoryDialog
  open={explorer.editor.addOpen}
  onOpenChange={(open) => (explorer.editor.addOpen = open)}
  tags={explorer.tags}
  knownTags={explorer.editor.knownTags}
  bind:tag={explorer.editor.addTag}
  bind:type={explorer.editor.addType}
  bind:contentTags={explorer.editor.addTags}
  bind:content={explorer.editor.addContent}
  onSubmit={addMemoryFromUi}
/>
<EditMemoryDialog
  open={explorer.editor.editOpen}
  onOpenChange={(open) => (explorer.editor.editOpen = open)}
  content={explorer.editor.editContent}
  type={explorer.editor.editType}
  tags={explorer.editor.editTags}
  knownTags={explorer.editor.knownTags}
  onSave={saveMarkdownAwareEdit}
/>
<AiCleanupDialog
  open={profile.aiCleanupOpen}
  onOpenChange={(open) => (profile.aiCleanupOpen = open)}
  profile={profile.userProfile}
  onApplied={profile.loadUserProfile}
/>
<TrashDialog
  bind:open={explorer.maintenance.trashOpen}
  items={explorer.maintenance.trashItems}
  loading={explorer.maintenance.trashLoading}
  error={explorer.maintenance.trashError}
  onRestore={explorer.maintenance.restoreTrashItem}
/>
