package main

import (
	"net"
	"testing"
	"time"

	"github.com/pion/turn/v5"
)

func relayFor(t *testing.T, server string) net.PacketConn {
	t.Helper()
	tcp, err := net.Dial("tcp4", server)
	if err != nil {
		t.Fatal(err)
	}
	client, err := turn.NewClient(&turn.ClientConfig{
		TURNServerAddr: server, Username: "gugu", Password: "secret", Conn: turn.NewSTUNConn(tcp),
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { client.Close(); _ = tcp.Close() })
	if err := client.Listen(); err != nil {
		t.Fatal(err)
	}
	conn, err := client.Allocate()
	if err != nil {
		t.Fatal(err)
	}
	return conn
}

func read(conn net.PacketConn) chan string {
	got := make(chan string, 64)
	go func() {
		buffer := make([]byte, 64)
		for {
			n, _, err := conn.ReadFrom(buffer)
			if err != nil {
				return
			}
			got <- string(buffer[:n])
		}
	}()
	return got
}

func TestRelaysOnlyBetweenItsOwnRelayAddresses(t *testing.T) {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server, err := serve(listener, "gugu", "secret")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = server.Close() }()
	one, other := relayFor(t, listener.Addr().String()), relayFor(t, listener.Addr().String())
	outside, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = outside.Close() }()
	received := map[string]chan string{"one": read(one), "outside": read(outside)}
	// Repeated: a relay takes packets only from addresses it was given permission for, which the first writes ask for.
	var through bool
	for attempt := 0; attempt < 20; attempt++ {
		for _, to := range []net.Addr{other.LocalAddr(), outside.LocalAddr()} {
			if _, err := one.WriteTo([]byte("hello"), to); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := other.WriteTo([]byte("back"), one.LocalAddr()); err != nil {
			t.Fatal(err)
		}
		select {
		case got := <-received["one"]:
			through = got == "back"
		case got := <-received["outside"]:
			t.Fatalf("reached a port that is not a relay: %q", got)
		case <-time.After(100 * time.Millisecond):
		}
	}
	if !through {
		t.Fatal("its own relay address did not get through")
	}
}
