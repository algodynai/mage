/** Loads the app again at one of its pages, so that no data of an earlier user or session stays. */
export function loadApp(page = ""): void {
  window.location.assign(`${import.meta.env.BASE_URL}${page}`);
}
