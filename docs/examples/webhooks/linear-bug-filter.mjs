#!/usr/bin/env node
// Filter for a Linear webhook: wake for a new issue with the label "Bug", and for an issue that gets this label later.
let body = "";
for await (const chunk of process.stdin) body += chunk;

const { action, type, data, url, updatedFrom } = JSON.parse(body);
const bug = data?.labels?.find((label) => label.name === "Bug");
// `updatedFrom.labelIds` is the labels before the change.
const added = action === "create" || (action === "update" && updatedFrom?.labelIds && !updatedFrom.labelIds.includes(bug?.id));

console.log(JSON.stringify(type === "Issue" && bug && added
  // A text: its first line is the short text on the line in the chat of a project.
  ? { wakeAgent: true, context: `${data.identifier} ${data.title}\n${url ?? data.url}` }
  : { wakeAgent: false }));
