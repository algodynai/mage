import { expect, it } from "vitest";
import { projectRoomMessage } from "./projection.js";

it("exposes only the public fields of a room message", () => {
  const row = {
    id: "r_3", roomId: "orchard", seq: 3, producerId: "web:fixture:note",
    authorId: "fixture", authorName: "Alice", audience: "room:orchard",
    text: "Pick the pears", timestamp: 1234, privateNote: "internal",
  };
  expect(projectRoomMessage(row)).toEqual({
    id: "r_3", role: "user", text: "Pick the pears", timestamp: 1234, sender: "Alice", senderId: "fixture", surface: "web",
  });
});

it.each(["slack", "mattermost"] as const)("projects a public %s mention with its surface", (surface) => {
  expect(projectRoomMessage({
    id: "r_4", roomId: "orchard", seq: 4, producerId: "platform:fixture:mention",
    authorId: "fixture", authorName: "Morgan", audience: "room:orchard",
    text: "Water the pears", timestamp: 1234, surface,
  })).toEqual({ id: "r_4", role: "user", sender: "Morgan", senderId: "fixture", text: "Water the pears", timestamp: 1234, surface });
});

it("projects the stored trace flag and falls back to the tool-call count", () => {
  const row = {
    id: "r_5", roomId: "orchard", seq: 5, producerId: "agent:pear:1:9", authorId: "pear", authorName: "Pear",
    audience: "room:orchard", text: "Done", timestamp: 1234, authorKind: "agent" as const, agentId: "pear",
  };
  const ref = { conversationId: 1, answerId: 9 };
  const thinkingRef = { ...ref, hasTrace: true as const };
  expect(projectRoomMessage({ ...row, ref: thinkingRef })).toMatchObject({ toolCallCount: 0, hasTrace: true });
  expect(projectRoomMessage({ ...row, ref: { ...ref, toolCalls: 3 } })).toMatchObject({ toolCallCount: 3, hasTrace: true });
  const plain = projectRoomMessage({ ...row, ref });
  expect(plain).toMatchObject({ toolCallCount: 0 });
  expect(plain).not.toHaveProperty("hasTrace");
});

it("projects room file references and their filenames in the feed", () => {
  expect(projectRoomMessage({
    id: "r_6", roomId: "orchard", seq: 6, producerId: "web:fixture:files",
    authorId: "fixture", authorName: "Alice", audience: "room:orchard",
    text: "See the harvest", timestamp: 1234,
    attachments: [{ fileId: "file-1", filename: "pears.png", mimeType: "image/png" }],
  })).toMatchObject({
    text: "See the harvest\n\nAttachments: pears.png",
    attachments: [{ fileId: "file-1", filename: "pears.png", mimeType: "image/png" }],
  });
});
