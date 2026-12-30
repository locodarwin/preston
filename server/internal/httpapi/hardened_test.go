package httpapi

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

// Everyone has one turn to export at a time, there are only so many, and one who waits too
// long hears so.
func TestTurnsToExport(t *testing.T) {
	was := exportWait
	exportWait = 300 * time.Millisecond
	t.Cleanup(func() { exportWait = was })
	h := &handlers{exports: make(chan struct{}, maxExports), exporting: map[string]bool{}}
	turn := func(who string) (func(), bool) {
		return h.exportTurn(httptest.NewRecorder(), httptest.NewRequest("GET", "/", nil), who)
	}
	first, ok := turn("a")
	if !ok {
		t.Fatal("no turn for the first")
	}
	if _, ok := turn("a"); ok {
		t.Error("one person has two turns")
	}
	second, ok := turn("b")
	if !ok {
		t.Fatal("no turn for another person")
	}
	if _, ok := turn("c"); ok {
		t.Error("more turns than there are")
	}
	first()
	if done, ok := turn("c"); !ok {
		t.Error("a turn that ended is not free")
	} else {
		done()
	}
	second()
}

// A copy counts as writing what it holds.
func TestCopiesAreSpent(t *testing.T) {
	s := newAuthServer(t)
	owner := s.browser(t)
	s.setup(t, owner)
	_, nb := owner.do("POST", "/notebooks", map[string]string{"name": "Team"})
	ws := nb["id"].(string)
	resp, made := owner.do("POST", "/notebooks/"+ws+"/notes", map[string]any{"title": "x", "body": strings.Repeat("some words ", 80_000)})
	if resp.StatusCode != 201 {
		t.Fatalf("a long note: %d", resp.StatusCode)
	}
	at := "/notebooks/" + ws + "/notes/" + made["id"].(string) + "/duplicate"
	for n := range 60 {
		resp, _ := owner.do("POST", at, nil)
		if resp.StatusCode == 429 {
			if n == 0 {
				t.Error("not even one copy")
			}
			return
		}
		if resp.StatusCode != 201 {
			t.Fatalf("copy %d: %d", n, resp.StatusCode)
		}
	}
	t.Error("60 copies of a long note, and no limit")
}

// An export that nobody takes is given up, and its turn is free again.
func TestAnExportNobodyTakesEnds(t *testing.T) {
	wait, stall := exportWait, exportStall
	exportWait, exportStall = 10*time.Second, time.Second
	t.Cleanup(func() { exportWait, exportStall = wait, stall })
	s := newAuthServer(t)
	owner := s.browser(t)
	s.setup(t, owner)
	_, nb := owner.do("POST", "/notebooks", map[string]string{"name": "Team"})
	ws := nb["id"].(string)
	big := make([]byte, 24<<20)
	_, _ = rand.Read(big)
	var buf bytes.Buffer
	fmt.Fprintf(&buf, "--x\r\nContent-Disposition: form-data; name=\"subnotebook_id\"\r\n\r\n%s\r\n--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.bin\"\r\n\r\n", owner.subnotebook(ws, "Mine"))
	buf.Write(big)
	buf.WriteString("\r\n--x--\r\n")
	req, _ := http.NewRequest("POST", owner.base+"/notebooks/"+ws+"/file-uploads", &buf)
	req.Header.Set("Content-Type", "multipart/form-data; boundary=x")
	req.Header.Set("Origin", owner.origin)
	resp, err := owner.http.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != 201 {
		t.Fatalf("the upload: %d", resp.StatusCode)
	}
	u, _ := url.Parse(s.URL)
	var cookies []string
	for _, c := range owner.http.Jar.Cookies(u) {
		cookies = append(cookies, c.Name+"="+c.Value)
	}
	conn, err := net.Dial("tcp", u.Host)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	_, _ = fmt.Fprintf(conn, "GET /api/v1/notebooks/%s/export HTTP/1.1\r\nHost: %s\r\nCookie: %s\r\n\r\n", ws, u.Host, strings.Join(cookies, "; "))
	if line, _ := bufio.NewReaderSize(conn, 16).ReadString('\n'); !strings.Contains(line, "200") {
		t.Fatalf("the one that stalls: %q", line)
	}
	// The same person's next one gets the turn once the first is given up, and all of it.
	for range 2 {
		resp, err = owner.http.Get(owner.base + "/notebooks/" + ws + "/export")
		if err != nil {
			t.Fatal(err)
		}
		n, err := io.Copy(io.Discard, resp.Body)
		_ = resp.Body.Close()
		if err != nil || resp.StatusCode != 200 || n < int64(len(big)) {
			t.Errorf("the next export: %d, %d bytes, %v", resp.StatusCode, n, err)
		}
	}
}
