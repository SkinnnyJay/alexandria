import { BlockList } from "node:net";

export const IP_VERSION_4 = 4;
export const IP_VERSION_6 = 6;

const IPV6 = "ipv6";
const GLOBAL_UNICAST_PREFIX = 3;
const TEREDO_PREFIX = 32;
const DOCUMENTATION_PREFIX = 32;
const SIX_TO_FOUR_PREFIX = 16;
const HEX_RADIX = 16;
const OCTET_BITS = 8;
const OCTET_MASK = 0xff;

// IPv6 is allowed by range, not denied by prefix: global unicast, minus the
// documentation and tunnelling blocks that can carry a private IPv4 address.
const GLOBAL_IPV6 = new BlockList();
GLOBAL_IPV6.addSubnet("2000::", GLOBAL_UNICAST_PREFIX, IPV6);
const SPECIAL_IPV6 = new BlockList();
SPECIAL_IPV6.addSubnet("2001::", TEREDO_PREFIX, IPV6);
SPECIAL_IPV6.addSubnet("2001:db8::", DOCUMENTATION_PREFIX, IPV6);
SPECIAL_IPV6.addSubnet("2002::", SIX_TO_FOUR_PREFIX, IPV6);

export function isGlobalIpv6(ip: string): boolean {
  return GLOBAL_IPV6.check(ip, IPV6) && !SPECIAL_IPV6.check(ip, IPV6);
}

function octets(group: number): string {
  return `${(group >> OCTET_BITS) & OCTET_MASK}.${group & OCTET_MASK}`;
}

/** IPv4 carried in an IPv4-mapped (::ffff:0:0/96) or NAT64 (64:ff9b::/96) address. */
export function embeddedIpv4(ip: string): string | undefined {
  const m = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (m) {
    const [, highHex, lowHex] = m;
    if (highHex === undefined || lowHex === undefined) return undefined;
    return `${octets(parseInt(highHex, HEX_RADIX))}.${octets(parseInt(lowHex, HEX_RADIX))}`;
  }
  const dotted = /^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  return dotted?.[1];
}
