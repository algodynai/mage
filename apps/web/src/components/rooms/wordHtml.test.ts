// @vitest-environment jsdom
import { expect, it } from "vitest";
import { sanitizeWordHtml } from "./wordHtml";

const parse = (html: string) => new DOMParser().parseFromString(sanitizeWordHtml(html), "text/html").body;

it("removes everything that could run, restyle the app or load from the network", () => {
  const body = parse(
    '<style>body { display: none }</style><script>window.hacked = true</script>'
    + '<p style="background:url(https://example.com/a)" class="ui-button" id="app" data-copy-code="x" onclick="hack()">Orchard</p>'
    + '<img src="https://example.com/pixel.png" onerror="hack()"><img src="/api/media/pixel.png">'
    + '<a href="javascript:hack()" target="_blank">Draft link</a><iframe src="https://example.com"></iframe>'
    + '<form action="https://example.com"><input type="image" src="data:image/png;base64,AAAA"></form>'
    + '<video src="data:video/mp4;base64,AAAA"></video><svg><image href="https://example.com/b.png"/></svg>',
  );
  expect(body.querySelector("script, style, iframe, form, input, video, svg")).toBeNull();
  expect(body.querySelector("[style], [class], [id], [data-copy-code], [onclick], [onerror], [href], [target], [src]")).toBeNull();
  expect(body.textContent).toContain("Orchard");
  expect(body.textContent).toContain("Draft link");
});

it("keeps what a Word document holds", () => {
  const source = '<h2>Harvest</h2><ol><li><strong>Pick</strong> <em>pears</em><sup>1</sup><br></li></ol>'
    + '<table><tbody><tr><td colspan="2">Crate</td></tr></tbody></table><p><img alt="Map" src="data:image/png;base64,AAAA"></p>';
  expect(parse(source).innerHTML).toBe(new DOMParser().parseFromString(source, "text/html").body.innerHTML);
});
