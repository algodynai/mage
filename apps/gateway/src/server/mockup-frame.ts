/**
 * A fixed page that runs the HTML of a `Mockup`, sent to it by its embedder. It never writes the HTML into itself: the
 * HTML runs in a `srcdoc` frame inside it. That frame takes this policy, and `frame-src 'none'` stops each navigation
 * of it before a request leaves. It answers each HTML with `null`.
 * From the frame inside, only a number goes back to the embedder.
 */
export const mockupFramePage = {
  body: `<!doctype html><meta charset="utf-8"><title>Mockup</title><style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;border:0;width:100%;height:100%}</style><body><script>
let frame;
addEventListener("message", ({ source, data }) => {
  if (source === parent && typeof data === "string") {
    frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts allow-forms");
    frame.title = "Mockup";
    frame.srcdoc = data;
    document.body.replaceChildren(frame);
    // Each height before this message is of the HTML before.
    parent.postMessage(null, "*");
  } else if (frame && source === frame.contentWindow && typeof data === "number") parent.postMessage(data, "*");
});
</script>`,
  headers: {
    "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts allow-forms",
  },
};
