const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * The DNS name in a typed value, or null. A pasted `https://` and a final `/` go. A port, a path, an IP address,
 * and a loopback name are not a host name of another device.
 */
export function parseHostName(value: string): string | null {
  const name = value.trim().toLowerCase().replace(/^https:\/\//, "").replace(/\/$/, "");
  const labels = name.split(".");
  if (name.length > 253 || !labels.every((label) => LABEL.test(label))) return null;
  // A numeric or hex last label makes the URL parser read the name as an IPv4 address.
  const last = labels.at(-1)!;
  return last === "localhost" || /^(?:\d+|0x[0-9a-f]*)$/.test(last) ? null : name;
}

/** The value of `remoteAccess.hostName` in the config. */
export function configuredHostName(value: string | undefined): string | null {
  return value ? parseHostName(value) : null;
}
