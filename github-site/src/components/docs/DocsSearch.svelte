<script lang="ts">
  import { onMount, tick } from "svelte";
  import Search from "@lucide/svelte/icons/search";
  import X from "@lucide/svelte/icons/x";
  import entries from "../../data/docs-search.json";

  type SearchHit = {
    title: string;
    href: string;
    lang: string;
    description: string;
    text: string;
  };

  type Props = {
    lang: string;
  };
  let { lang }: Props = $props();
  let dialog: HTMLDialogElement;
  let results: HTMLUListElement;
  let query = $state("");
  let inputEl = $state<HTMLInputElement | null>(null);
  let active = $state(0);

  const locale = $derived(lang === "" ? "en" : lang);
  const corpus = $derived((entries as SearchHit[]).filter((entry) => entry.lang === locale));

  const hits = $derived.by(() => {
    const q = query.trim().toLowerCase();
    if (!q) return corpus.slice(0, 8);
    const terms = q.split(/\s+/).filter(Boolean);
    return corpus
      .map((entry) => {
        const hay = `${entry.title} ${entry.description} ${entry.text}`.toLowerCase();
        const score = terms.reduce((sum, term) => {
          if (entry.title.toLowerCase().includes(term)) return sum + 8;
          if (entry.description.toLowerCase().includes(term)) return sum + 3;
          if (hay.includes(term)) return sum + 1;
          return sum - 20;
        }, 0);
        return { entry, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 12)
      .map((item) => item.entry);
  });

  function resetResults() {
    active = 0;
    results.scrollTop = 0;
  }

  onMount(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (dialog.open) dialog.close();
        else requestOpen();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function requestOpen() {
    dialog.showModal();
    resetResults();
    inputEl?.focus();
  }

  function go(href: string) {
    dialog.close();
    window.location.assign(href);
  }

  async function onInputKey(event: KeyboardEvent) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      active = Math.min(active + 1, Math.max(hits.length - 1, 0));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      active = Math.max(active - 1, 0);
    } else if (event.key === "Enter") {
      const hit = hits[active];
      if (!hit) return;
      event.preventDefault();
      go(hit.href);
      return;
    } else return;
    await tick();
    dialog.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }
</script>

<button
  class="docs__search-trigger inline-flex h-10 w-full items-center gap-3 rounded-xl border ps-2.25 pe-2 text-sm text-muted-foreground transition-colors hover:text-foreground-bright focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
  type="button"
  aria-label="Search docs"
  title="Search (⌘K)"
  onclick={requestOpen}
>
  <Search class="size-4 shrink-0 stroke-current" stroke-width={2} aria-hidden="true" />
  <span class="flex-1 text-start font-medium">Search</span>
  <span class="ms-auto inline-flex gap-0.5" aria-hidden="true">
    <kbd
      class="rounded-md border border-border/50 bg-background px-1.5 font-sans text-[0.7rem] text-muted-foreground"
    >
      ⌘
    </kbd>
    <kbd
      class="rounded-md border border-border/50 bg-background px-1.5 font-sans text-[0.7rem] text-muted-foreground"
    >
      K
    </kbd>
  </span>
</button>

<dialog
  bind:this={dialog}
  class="docs-search rounded-xl border border-border bg-popover shadow-xl"
  aria-label="Search docs"
  closedby="any"
  onclose={() => {
    query = "";
    active = 0;
  }}
>
  <div class="flex items-center gap-2 border-b border-border px-3 py-2.5">
    <Search
      class="size-4 shrink-0 stroke-current text-muted-foreground"
      stroke-width={2}
      aria-hidden="true"
    />
    <input
      bind:this={inputEl}
      class="min-w-0 flex-1 border-0 bg-transparent text-base text-foreground-bright outline-none placeholder:text-muted-foreground"
      type="search"
      aria-label="Search docs"
      role="combobox"
      aria-expanded="true"
      aria-controls="docs-results"
      aria-activedescendant={hits.length ? `docs-result-${active}` : undefined}
      placeholder="Search docs…"
      autocomplete="off"
      autocapitalize="off"
      spellcheck="false"
      bind:value={query}
      oninput={resetResults}
      onkeydown={onInputKey}
    />
    <kbd
      class="hidden rounded-md border border-border/50 bg-background px-1.5 font-sans text-[0.7rem] text-muted-foreground sm:inline-block"
    >
      Esc
    </kbd>
    <button
      class="inline-flex border-0 bg-transparent size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground-bright focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:hidden"
      type="button"
      aria-label="Close"
      onclick={() => dialog.close()}
    >
      <X class="size-4 stroke-current" stroke-width={2} aria-hidden="true" />
    </button>
  </div>
  <ul
    class="m-0 list-none overflow-auto p-1.5"
    bind:this={results}
    id="docs-results"
    aria-label="Search results"
    role="listbox"
  >
    {#if hits.length === 0}
      <li class="px-3 py-4 text-sm text-muted-foreground">No results</li>
    {:else}
      {#each hits as hit, i}
        <li>
          <a
            class={[
              "grid gap-0.5 rounded-lg px-3 py-2.5 text-inherit no-underline transition-colors",
              i === active ? "bg-primary/14" : "hover:bg-primary/10",
            ].join(" ")}
            href={hit.href}
            id={`docs-result-${i}`}
            role="option"
            aria-selected={i === active}
            onmouseenter={() => (active = i)}
            onclick={(event) => {
              event.preventDefault();
              go(hit.href);
            }}
          >
            <span class="text-[0.9rem] font-semibold text-foreground-bright">{hit.title}</span>
            {#if hit.description}
              <span class="line-clamp-2 text-[0.78rem] leading-snug text-muted-foreground">
                {hit.description}
              </span>
            {/if}
          </a>
        </li>
      {/each}
    {/if}
  </ul>
</dialog>
