package netguard

import (
	"context"
	"errors"
	"net/netip"
	"testing"
)

func TestOnlyPublicAddressesArePublic(t *testing.T) {
	for _, s := range []string{"127.0.0.1", "::1", "169.254.169.254", "0.0.0.0", "0.1.2.3", "10.0.0.5", "172.16.0.1", "192.168.1.1", "100.64.0.1",
		"198.18.0.1", "240.0.0.1", "255.255.255.255", "224.0.0.1", "fe80::1", "fd00::1", "::ffff:10.0.0.5", "::ffff:127.0.0.1", "64:ff9b::a00:5", "2002:a00:5::1", "::10.0.0.5", "::"} {
		if err := Public(netip.MustParseAddr(s)); !errors.Is(err, ErrAddress) {
			t.Errorf("%s passed: %v", s, err)
		}
	}
	for _, s := range []string{"1.1.1.1", "151.101.2.132", "2606:4700::1111", "::ffff:1.1.1.1"} {
		if err := Public(netip.MustParseAddr(s)); err != nil {
			t.Errorf("%s: %v", s, err)
		}
	}
	if NotLocal(netip.MustParseAddr("10.0.0.5")) != nil || NotLocal(netip.MustParseAddr("::ffff:169.254.169.254")) == nil {
		t.Error("NotLocal lets private networks through and nothing nearer")
	}
	for _, h := range []string{"localhost", "127.0.0.1", "[::1]", "10.0.0.5"} {
		if _, err := DialPublic(context.Background(), "tcp", h+":443"); !errors.Is(err, ErrAddress) {
			t.Errorf("dialled %s: %v", h, err)
		}
	}
}
