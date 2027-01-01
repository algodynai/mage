import type { OpenLoop } from "../../api/open-loops";
import type { GatewayName } from "../../api/gateway";

/** A memory loop can have no date. It comes after all dated items. */
const since = ({ at }: OpenLoop) => at ?? Number.MAX_SAFE_INTEGER;

/** The server order of questions: with a due date first, earliest first, then the longest wait. */
const byDue = (a: OpenLoop, b: OpenLoop) =>
  (a.due ?? "9999-99-99").localeCompare(b.due ?? "9999-99-99") || since(a) - since(b);

/** `later` is set on a loop that arrived after the first list of its gateway: it goes to the end. */
type Place = { later: number; unread: boolean; item: OpenLoop; nth: number };

const compare = (a: Place, b: Place) =>
  a.later - b.later || Number(b.unread) - Number(a.unread) || byDue(a.item, b.item) || a.nth - b.nth;

/**
 * The places of the waiting rows. The first list of a gateway in a visit fixes them: unread first, then due date,
 * then longest wait. No mark, new text or new date moves a row after that.
 */
export function createPlaces() {
  const gateways = new Map<GatewayName, Map<string, Place>>();
  /** The gateways whose next list fixes the places again, each with its number of the last read of before. */
  const stale = new Map<GatewayName, number>();
  let arrivals = 0;
  const of = (item: OpenLoop) => gateways.get(item.gateway)?.get(item.id);

  return {
    /** A list of one gateway, from the read with this number. */
    listed: (gateway: GatewayName, items: OpenLoop[], read: number, unread: (item: OpenLoop) => boolean) => {
      const again = stale.get(gateway);
      const first = !gateways.has(gateway) || (again !== undefined && read > again);
      if (first) {
        gateways.set(gateway, new Map());
        stale.delete(gateway);
      }
      const places = gateways.get(gateway)!;
      for (const item of [...items].sort(byDue)) {
        if (!places.has(item.id)) places.set(item.id, { later: first ? 0 : ++arrivals, unread: unread(item), item, nth: places.size });
      }
    },
    /** A new visit: the next list of each gateway fixes its places again. */
    revisit: (count: (gateway: GatewayName) => number) => {
      for (const gateway of gateways.keys()) stale.set(gateway, count(gateway));
    },
    forget: (gateway: GatewayName) => void gateways.delete(gateway),
    /** A row without a place comes after all rows with one. */
    compare: (a: OpenLoop, b: OpenLoop) => {
      const left = of(a), right = of(b);
      if (left && right) return compare(left, right);
      return left ? -1 : right ? 1 : byDue(a, b);
    },
    /** These rows were placed with unread loops before read ones. */
    unreadFirst: (items: OpenLoop[]) => {
      const first = items.map(of).filter((place) => place?.later === 0);
      return first.some((place) => place!.unread) && first.some((place) => !place!.unread);
    },
  };
}
