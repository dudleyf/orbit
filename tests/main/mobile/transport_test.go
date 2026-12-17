// The test parent owns stdin and stdout. Only Tailcat's authenticated peer
// identity and a bounded request cross into the Orbit fixture.
package mobile

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/netip"
	"os"
	"regexp"
	"testing"
	"time"

	"github.com/tailscale/tailcat"
	"tailscale.com/tailcfg"
	"tailscale.com/tstest/integration"
	"tailscale.com/types/key"
	"tailscale.com/types/logger"
)

func TestGateway(t *testing.T) {
	s := &tailcat.Server{Region: region(t), Logf: logger.Discard}
	if peer := os.Getenv("PILOT_PEER"); peer != "" {
		s.AllowClient = func(k key.NodePublic) bool { return k.String() == peer }
	}
	ln, err := s.Listen(t.Context(), "tcp", ":8642")
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	defer ln.Close()
	input := make(chan string)
	go func() {
		defer ln.Close()
		defer close(input)
		scanner := bufio.NewScanner(os.Stdin)
		scanner.Buffer(nil, 65536)
		for scanner.Scan() {
			input <- scanner.Text()
		}
	}()
	out := json.NewEncoder(os.Stdout)
	// This contains a secret. Never pass the address as a process argument.
	if err := out.Encode(map[string]string{"address": string(s.TailcatAddr())}); err != nil {
		t.Fatal(err)
	}
	for {
		c, err := ln.Accept()
		if errors.Is(err, net.ErrClosed) {
			return
		}
		if err != nil {
			t.Fatal(err)
		}
		stop, err := exchange(s, c, input, out)
		if err != nil {
			t.Fatal(err)
		}
		if stop {
			return
		}
	}
}

func exchange(s *tailcat.Server, c net.Conn, input <-chan string, out *json.Encoder) (bool, error) {
	defer c.Close()
	peer, ok := s.PeerKey(c.RemoteAddr())
	if !ok {
		return false, nil
	}
	if err := c.SetDeadline(time.Now().Add(15 * time.Second)); err != nil {
		return false, err
	}
	data, err := io.ReadAll(io.LimitReader(c, 8193))
	if err != nil || len(data) > 8192 || !json.Valid(data) {
		return false, nil
	}
	if err := out.Encode(struct {
		Peer    string          `json:"peer"`
		Request json.RawMessage `json:"request"`
	}{peer.String(), data}); err != nil {
		return false, err
	}
	line, ok := <-input
	if !ok {
		return true, nil
	}
	if line == "drop" {
		return false, nil
	}
	// A client can disappear while the host is processing its request.
	_, _ = c.Write([]byte(line))
	return false, nil
}

func region(t *testing.T) *tailcfg.DERPRegion {
	relay := os.Getenv("PILOT_RELAY")
	if relay == "" {
		return integration.RunDERPAndSTUN(t, logger.Discard, "127.0.0.1").Regions[1]
	}
	if ip, err := netip.ParseAddr(relay); err == nil {
		// Only for synthetic trials on a trusted private Wi-Fi network.
		if !ip.Is4() || !ip.IsPrivate() {
			t.Fatal("expected a private LAN IPv4 address")
		}
		return integration.RunDERPAndSTUN(t, logger.Discard, relay).Regions[1]
	}
	if len(relay) > 253 || !regexp.MustCompile(`^([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,63}$`).MatchString(relay) {
		t.Fatal("invalid relay hostname")
	}
	return &tailcfg.DERPRegion{RegionID: 900, RegionCode: "pilot", Nodes: []*tailcfg.DERPNode{{
		Name: "900a", RegionID: 900, HostName: relay, DERPPort: 443, STUNPort: -1,
	}}}
}
