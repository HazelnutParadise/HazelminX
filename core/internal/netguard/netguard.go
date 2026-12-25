// Package netguard says which addresses the server may connect to when a
// person names the host. Check it on the address that is dialled, not on a
// lookup made earlier: a name can answer differently the second time.
package netguard

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strings"
	"time"
)

var (
	ErrAddress = errors.New("address not allowed")
	ErrResolve = errors.New("the host name cannot be resolved")
)

// NotLocal refuses this machine and its link: loopback, link-local (cloud
// metadata), unspecified and multicast. Private networks pass, since a
// company's own Git server is often there.
func NotLocal(ip netip.Addr) error {
	ip = ip.Unmap()
	if ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified() || ip.IsMulticast() || ip.IsInterfaceLocalMulticast() ||
		ip.Is4() && ip.As4()[0] == 0 { // 0.0.0.0/8 reaches this host on Linux
		return fmt.Errorf("%w: %s", ErrAddress, ip)
	}
	return nil
}

// inside are ranges that are not the public internet, beyond what netip
// knows as private, and IPv6 ranges that lead to an IPv4 address.
var inside = func() (out []netip.Prefix) {
	for _, s := range []string{"100.64.0.0/10", "192.0.0.0/24", "192.0.2.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "240.0.0.0/4",
		"64:ff9b::/96", "64:ff9b:1::/48", "2002::/16", "2001::/32", "2001:db8::/32", "100::/64", "fec0::/10", "::/96"} {
		out = append(out, netip.MustParsePrefix(s))
	}
	return out
}()

// Public refuses everything that is not a public address.
func Public(ip netip.Addr) error {
	ip = ip.Unmap()
	if err := NotLocal(ip); err != nil {
		return err
	}
	if !ip.IsValid() || ip.IsPrivate() {
		return fmt.Errorf("%w: %s", ErrAddress, ip)
	}
	for _, p := range inside {
		if p.Contains(ip.WithZone("")) {
			return fmt.Errorf("%w: %s", ErrAddress, ip)
		}
	}
	return nil
}

// ResolvePublic returns the addresses of host. One that is not public refuses
// them all: whoever connects later may be given that one.
func ResolvePublic(ctx context.Context, host string) ([]netip.Addr, error) {
	host = strings.Trim(host, "[]")
	ips := []netip.Addr{}
	if ip, err := netip.ParseAddr(host); err == nil {
		ips = append(ips, ip)
	} else if ips, err = net.DefaultResolver.LookupNetIP(ctx, "ip", host); err != nil || len(ips) == 0 {
		return nil, ErrResolve
	}
	for _, ip := range ips {
		if err := Public(ip); err != nil {
			return nil, err
		}
	}
	return ips, nil
}

// DialPublic is a DialContext that reaches public addresses only.
func DialPublic(ctx context.Context, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	ips, err := ResolvePublic(ctx, host)
	if err != nil {
		return nil, err
	}
	d := net.Dialer{Timeout: 10 * time.Second}
	var last error
	for _, ip := range ips {
		c, err := d.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
		if err == nil {
			return c, nil
		}
		last = err
	}
	return nil, last
}
