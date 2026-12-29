import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

it.each([
  ["ThreadWorking.tsx", "ThreadWorking.css", "durable-thread-nova"],
  ["TraceView.tsx", "RunNova.css", "room-run-nova"],
])("%s loads its canvas sizing without a route stylesheet", (component, stylesheet, className) => {
  expect(read(component)).toContain(`import "./${stylesheet}";`);
  expect(read(stylesheet)).toMatch(new RegExp(`\\.${className} canvas\\s*\\{[^}]*width: 100%;[^}]*height: 100%;`));
});
