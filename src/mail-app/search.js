import { getErrorMessage } from "../shared/errors.js";

const DEFAULT_SEARCH_DELAY_MS = 250;
const DEFAULT_SEARCH_LIMIT = 50;

export function createSearchController(
  state,
  renderer,
  ui,
  invoke,
  {
    delayMs = DEFAULT_SEARCH_DELAY_MS,
    schedule = setTimeout,
    cancelSchedule = clearTimeout,
  } = {},
) {
  let timer = null;
  let generation = 0;
  let disposed = false;

  function cancelPendingSearch() {
    generation += 1;
    if (timer !== null) {
      cancelSchedule(timer);
      timer = null;
    }
  }

  async function run(query, runGeneration) {
    try {
      const response = await invoke("search_emails", {
        query,
        limit: DEFAULT_SEARCH_LIMIT,
      });
      if (disposed || runGeneration !== generation || state.query.trim() !== query) {
        return;
      }

      state.searchResults = Array.isArray(response?.emails)
        ? response.emails
        : [];
    } catch (error) {
      if (disposed || runGeneration !== generation) return;
      state.searchResults = [];
      ui.showMessage?.(`Search failed: ${getErrorMessage(error)}`, true);
    } finally {
      if (!disposed && runGeneration === generation) {
        state.isSearching = false;
        renderer.renderList();
      }
    }
  }

  function updateQuery(value) {
    cancelPendingSearch();
    state.query = String(value ?? "");
    const query = state.query.trim();

    if (!query) {
      state.searchResults = [];
      state.isSearching = false;
      renderer.renderList();
      return;
    }

    state.searchResults = [];
    state.isSearching = true;
    state.selectedId = null;
    renderer.renderList();

    const runGeneration = generation;
    timer = schedule(() => {
      timer = null;
      void run(query, runGeneration);
    }, delayMs);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelPendingSearch();
  }

  return { dispose, updateQuery };
}

