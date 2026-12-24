package ydoc_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/locodarwin/preston/server/internal/ydoc"
)

// randomDoc is one of shared/doc-random.json: any document the editor allows,
// which web/src/lib/docs/docRandom.spec.ts makes, with what the server writes
// for it and reads from that. Whether that is right is judged there.
type randomDoc struct {
	Seed int             `json:"seed"`
	JSON json.RawMessage `json:"json"`
	Web  string          `json:"web,omitempty"`
	Md   string          `json:"md"`
	Read json.RawMessage `json:"read,omitempty"`
	// ReadWeb is what it reads from the app's words, where those are others.
	ReadWeb json.RawMessage `json:"readWeb,omitempty"`
}

func TestRandomDocs(t *testing.T) {
	path := os.Getenv("PRESTON_DOCS_FILE")
	if path == "" {
		path = filepath.Join(filepath.Dir(vectorsPath()), "doc-random.json")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var docs []randomDoc
	if err := json.Unmarshal(raw, &docs); err != nil {
		t.Fatal(err)
	}
	// read is what the server reads, if that is not the document itself.
	read := func(md string, doc *ydoc.Node) json.RawMessage {
		if back := ydoc.Parse(md); !ydoc.Equal(back, doc) {
			return json.RawMessage(ydoc.Canonical(back))
		}
		return nil
	}
	same := func(a, b json.RawMessage) bool {
		return (a == nil) == (b == nil) && (a == nil || ydoc.Equal(node(t, a), node(t, b)))
	}
	for i := range docs {
		d := &docs[i]
		doc := node(t, d.JSON)
		now := randomDoc{Seed: d.Seed, JSON: d.JSON, Web: d.Web, Md: ydoc.Markdown(doc)}
		now.Read = read(now.Md, doc)
		if d.Web != "" {
			now.ReadWeb = read(d.Web, doc)
		}
		if !*update && (now.Md != d.Md || !same(now.Read, d.Read) || !same(now.ReadWeb, d.ReadWeb)) {
			t.Errorf("seed %d: wrote\n%s\nand read %s\nthe file has\n%s\nread as %s\nto keep this: PRESTON_DOCS=keep npx vitest --run docRandom, in web/", d.Seed, now.Md, now.Read, d.Md, d.Read)
		}
		*d = now
	}
	if *update {
		b, err := json.Marshal(docs)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, append(b, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}
