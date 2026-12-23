package main

import (
	"net"
	"net/http"
	"net/http/cookiejar"
	"testing"

	"github.com/locodarwin/preston/server/internal/dbtest"
)

// The disk fills up while devices write. What the server can't keep it says
// to send again, and never refuses; what it said is kept is; reading goes
// on; and once there is room everything goes, whether or not the server was
// killed, and started again, with the disk still full.
func TestAFullDiskLosesNothing(t *testing.T) {
	dbtest.OnSmallDisk(t, 24, func(t *testing.T, dir string) {
		k := newKillable(t, dir)
		if err := k.start(); err != nil {
			t.Fatal(err)
		}
		shared, devices := k.setup(3)
		for round, spare := range []int64{200 << 10, 60 << 10, 0} {
			empty := dbtest.Fill(t, dir, spare)
			// Until every device is told that there is no room.
			for _, d := range devices {
				before := d.putOff
				for n := 0; d.putOff < before+3 && len(d.refused) == 0; n++ {
					if n > 5000 {
						t.Fatal("the disk never filled")
					}
					if len(d.outbox) == 0 {
						d.write(shared)
					}
					d.send(k.client)
				}
			}
			d := devices[0]
			before := d.putOff
			file := newFile()
			if d.upload(k.client, file) || d.putOff != before+1 {
				t.Errorf("a file sent to a full disk was not put off: %v", d.refused)
			}
			d.replica = nil
			if err := d.pull(k.client); err != nil {
				t.Errorf("reading with a full disk: %v", err)
			}
			// From another address, which the session would note.
			away := &http.Client{Jar: k.client.Jar, Transport: &http.Transport{DialContext: (&net.Dialer{LocalAddr: &net.TCPAddr{IP: net.IPv4(127, 0, 0, byte(2+round))}}).DialContext}}
			if resp, raw, err := k.call(away, "GET", "/notebooks", "", nil, nil); err != nil || resp.StatusCode != http.StatusOK {
				t.Errorf("reading with a full disk: %v %s", err, raw)
			}
			away.CloseIdleConnections()
			if round > 0 {
				k.kill()
				if err := k.start(); err != nil {
					t.Fatalf("with a full disk %v", err)
				}
			}
			// A window that couldn't be signed in can be once there is room.
			jar, _ := cookiejar.New(nil)
			window := &http.Client{Jar: jar}
			if round > 0 {
				code, err := k.signIn(window)
				// The database's log can have room for it within itself, whatever the
				// disk has. The key is used then, and only a start gives another.
				for n := 0; err == nil && code == http.StatusOK && n < 20; n++ {
					k.kill()
					if err := k.start(); err != nil {
						t.Fatalf("with a full disk %v", err)
					}
					window.Jar, _ = cookiejar.New(nil)
					code, err = k.signIn(window)
				}
				if err != nil || code != http.StatusServiceUnavailable {
					t.Errorf("signing in with a full disk = %d %v", code, err)
				}
			}
			empty()
			if round > 0 {
				if code, err := k.signIn(window); err != nil || code >= 400 {
					t.Errorf("signing in once there is room = %d %v", code, err)
				}
			}
			k.drain(devices)
			k.check(devices)
		}
	})
}
