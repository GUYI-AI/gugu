// A TURN server for the computers this desktop added over SSH: it listens on loopback only, and another computer reaches
// it through `ssh -R`. It relays only between its own relay addresses, so nothing else on this computer can be sent to
// through it. The login is the first line of stdin, the port is printed, and it ends when stdin closes with its parent.
package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"sync"

	"github.com/pion/turn/v5"
)

const realm = "gugu"

func main() {
	input := bufio.NewReader(os.Stdin)
	line, err := input.ReadString('\n')
	check(err)
	var login struct{ Username, Password string }
	check(json.Unmarshal([]byte(line), &login))
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	check(err)
	server, err := serve(listener, login.Username, login.Password)
	check(err)
	fmt.Println(listener.Addr().(*net.TCPAddr).Port)
	_, _ = io.Copy(io.Discard, input)
	check(server.Close())
}

func serve(listener net.Listener, username, password string) (*turn.Server, error) {
	key := turn.GenerateAuthKey(username, realm, password)
	loopback := net.ParseIP("127.0.0.1")
	return turn.NewServer(turn.ServerConfig{
		Realm: realm,
		AuthHandler: func(attributes *turn.RequestAttributes) (string, []byte, bool) {
			return username, key, attributes.Username == username
		},
		ListenerConfigs: []turn.ListenerConfig{{
			Listener: listener,
			RelayAddressGenerator: &ownRelaysOnly{
				RelayAddressGenerator: &turn.RelayAddressGeneratorStatic{RelayAddress: loopback, Address: "127.0.0.1"},
				open:                  map[string]bool{},
			},
		}},
	})
}

// ownRelaysOnly keeps the relay addresses this process allocated and still holds, and drops anything addressed
// elsewhere. A write holds the lock, so a relay cannot give its port back between the check and the send.
type ownRelaysOnly struct {
	turn.RelayAddressGenerator
	mu   sync.RWMutex
	open map[string]bool // "ip:port"
}

func (own *ownRelaysOnly) AllocatePacketConn(conf turn.AllocateListenerConfig) (net.PacketConn, net.Addr, error) {
	conn, address, err := own.RelayAddressGenerator.AllocatePacketConn(conf)
	if err != nil {
		return nil, nil, err
	}
	return own.register(conn, address), address, nil
}

func (own *ownRelaysOnly) register(conn net.PacketConn, address net.Addr) *relayConn {
	own.mu.Lock()
	defer own.mu.Unlock()
	own.open[address.String()] = true
	return &relayConn{PacketConn: conn, own: own, address: address.String()}
}

var errTCPRelay = errors.New("this relay carries UDP only")

func (own *ownRelaysOnly) AllocateListener(turn.AllocateListenerConfig) (net.Listener, net.Addr, error) {
	return nil, nil, errTCPRelay
}

func (own *ownRelaysOnly) AllocateConn(turn.AllocateConnConfig) (net.Conn, error) {
	return nil, errTCPRelay
}

type relayConn struct {
	net.PacketConn
	own     *ownRelaysOnly
	address string
}

// WriteTo says a dropped packet was sent, as a network does: an error would end the allocation.
func (conn *relayConn) WriteTo(packet []byte, to net.Addr) (int, error) {
	conn.own.mu.RLock()
	defer conn.own.mu.RUnlock()
	if !conn.own.open[to.String()] {
		return len(packet), nil
	}
	return conn.PacketConn.WriteTo(packet, to)
}

func (conn *relayConn) Close() error {
	conn.own.mu.Lock()
	defer conn.own.mu.Unlock()
	delete(conn.own.open, conn.address)
	return conn.PacketConn.Close()
}

func check(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
