import { fileResourceDomains } from "../mcp-apps/file-provider.js";

const resources = fileResourceDomains.join(" ");

/**
 * A fixed page that shows one HTML file, sent to it by its embedder. A `srcdoc` frame inherits the policy of
 * the app page, which blocks CDN resources. This page has its own policy, and the policy sandboxes it.
 */
export const htmlPreviewPage = {
  body: `<!doctype html><meta charset="utf-8"><script>
addEventListener("message", function show(event) {
  if (event.source !== parent) return;
  removeEventListener("message", show);
  document.open();
  document.write(event.data);
  document.close();
});
</script>`,
  headers: {
    "Content-Security-Policy": `default-src 'none'; script-src 'unsafe-inline' ${resources}; style-src 'unsafe-inline' ${resources}; img-src data: ${resources}; font-src data: ${resources}; media-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts`,
  },
};
