import type { RoomRef } from "../api/rooms";

export const roomPinPrefix = "room/";

export function roomPinKey({ gateway, id }: RoomRef): string {
  return `${roomPinPrefix}${encodeURIComponent(gateway ?? "")}/${id}`;
}
