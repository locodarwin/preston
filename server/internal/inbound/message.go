// Package inbound is emailing a note in: reading a mailbox, telling which of its mail is
// addressed to someone's private address, and making notes in their Unfiled of what they
// accept. Nothing in a message is run or fetched, and nothing here replies to anyone.
package inbound

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	// Mail arrives in every character set there is.
	"github.com/emersion/go-message"
	_ "github.com/emersion/go-message/charset"
	"github.com/emersion/go-message/mail"
	"golang.org/x/net/publicsuffix"
)

const (
	// maxMessage is the largest message read: one file at its limit, which base64 makes a
	// third larger, and a little more. All of it is in memory while it is read.
	maxMessage = 36 << 20
	// maxFile is the largest file kept, as for one uploaded.
	maxFile = 25 << 20
	// maxPlainRead and maxHTMLRead bound the text read of one message, all its
	// parts together. HTML is less because it costs far more to parse.
	maxPlainRead = 4 << 20
	maxHTMLRead  = 2 << 20
	// maxHeaderRead is how much of a message's headers is read to decide about it.
	maxHeaderRead = 256 << 10
	// maxSubjectRead keeps the work of tidying a subject in proportion.
	maxSubjectRead = 4 << 10
	// Longer than these, a header is taken for missing. Some of what reads them takes the
	// square of their length, and no mail program writes them so long.
	maxFromRead = 4 << 10
	maxDateRead = 200
	maxIDRead   = 1000
	// maxFiles is how many files of one message are kept.
	maxFiles = 20
	// A message is refused before any parsing for more structure than mail has:
	// the parser has no limit of its own on how deep parts nest or how many there
	// are, and each level costs it memory and every read a pass through them all.
	maxBoundaries    = 32
	maxBoundaryLines = 5000
	maxLines         = 2 << 20
)

// ErrTooComplex says a message has more structure than an email should.
var ErrTooComplex = errors.New("too complex to read")

// checkStructure looks over a whole message for what would make parsing it costly.
func checkStructure(raw []byte) error {
	if len(raw) > maxMessage {
		return ErrTooComplex
	}
	if bytes.Count(raw, []byte("\n")) > maxLines {
		return ErrTooComplex
	}
	if countFold(raw, "boundary") > maxBoundaries {
		return ErrTooComplex
	}
	if bytes.Count(raw, []byte("\n--")) > maxBoundaryLines {
		return ErrTooComplex
	}
	return nil
}

// countFold counts a lowercase word in any case, without copying a large message.
func countFold(raw []byte, word string) int {
	n := 0
	for i := 0; i+len(word) <= len(raw); i++ {
		if raw[i]|0x20 == word[0] && bytes.EqualFold(raw[i:i+len(word)], []byte(word)) {
			n++
			i += len(word) - 1
		}
	}
	return n
}

// Attachment is a file in a message.
type Attachment struct {
	Name, Type string
	Data       []byte
	// ID is what the message's HTML names it by, to show it among the words.
	ID string
	// Size is its length when too large to keep, with no Data.
	Size int64
}

// Message is what is needed of an email.
type Message struct {
	// From is the sender's one address, lowercased; empty if it has none or many.
	From      string
	MessageID string
	Subject   string
	Date      time.Time
	// Text is the message as plain text, and HTML as HTML. Most have both.
	Text, HTML  string
	Attachments []Attachment
	// MoreFiles is how many files were past the number kept.
	MoreFiles int
	// Size is the whole message's length, as far as known.
	Size int64
	// TooLarge says the message is not to be read.
	TooLarge bool
	// Lost says, a line for each, what of the message could not be read whole.
	Lost []string

	header mail.Header
	// raw is a fingerprint of the headers as they came, where only those were read.
	raw string
}

// clean makes text safe to store: valid UTF-8 with no NUL, which Postgres refuses.
func clean(s string) string {
	return strings.ReplaceAll(strings.ToValidUTF8(s, "�"), "\x00", "")
}

// lose notes what could not be read, each thing once.
func (m *Message) lose(line string) {
	if !slices.Contains(m.Lost, line) && len(m.Lost) < maxFiles {
		m.Lost = append(m.Lost, line)
	}
}

const (
	lostEnd     = "This email ended before it should have, so something may be missing."
	lostPart    = "A part of this email could not be read, so it is not here."
	lostRest    = "The rest of this email was too long to keep here."
	lostLetters = "Some letters of this email may be wrong, as Preston doesn't know the character set it is in."
	lostWords   = "Some of this email's text may be wrong or missing, as it could not all be read."
)

// Parse reads an email. A part it cannot read is left out rather than losing the rest, and
// is said in Lost.
func Parse(r io.Reader) (*Message, error) {
	e, err := message.Read(r)
	if e == nil {
		if err == nil {
			err = errors.New("not an email")
		}
		return nil, err
	}
	header := mail.Header{Header: e.Header}
	m := &Message{header: header}
	// One From header holding one address. With more, which one a provider checked
	// is anyone's guess.
	froms := header.FieldsByKey("From")
	count := 0
	for froms.Next() {
		count++
	}
	if count == 1 && len(header.Get("From")) <= maxFromRead {
		if from, err := header.AddressList("From"); err == nil && len(from) == 1 {
			m.From = strings.ToLower(clean(strings.TrimSpace(from[0].Address)))
		}
	}
	m.MessageID = messageID(header.Get("Message-Id"))
	if s, err := header.Subject(); err == nil || message.IsUnknownCharset(err) {
		if len(s) > maxSubjectRead {
			s = s[:maxSubjectRead]
		}
		m.Subject = clean(s)
	}
	if len(header.Get("Date")) <= maxDateRead {
		if d, err := header.Date(); err == nil {
			m.Date = d
		}
	}
	var plain, rich strings.Builder
	m.walk(e, err, &plain, &rich)
	m.Text, m.HTML = clean(plain.String()), clean(rich.String())
	return m, nil
}

// messageID is what stands between the marks of a Message-ID header. It is read here and not
// by the mail library, whose reading of comments takes the square of their length, and this
// is read before anything is known of the sender.
func messageID(raw string) string {
	if len(raw) > maxIDRead {
		return ""
	}
	if _, after, ok := strings.Cut(raw, "<"); ok {
		raw, _, _ = strings.Cut(after, ">")
	}
	return clean(strings.TrimSpace(raw))
}

// walk reads a message or a part of one, and the parts in it. err is what the library said
// against it, which it can be read in spite of. How deep parts go was seen to before
// (checkStructure).
func (m *Message) walk(e *message.Entity, err error, plain, rich *strings.Builder) {
	parts := e.MultipartReader()
	if parts == nil {
		m.leaf(e, err, plain, rich)
		return
	}
	if _, params, _ := e.Header.ContentType(); params["boundary"] == "" {
		// Nothing tells its parts apart, so it is all words.
		m.lose(lostWords)
		if all, _ := readText(plain, e.Body, maxPlainRead, false); !all {
			m.lose(lostRest)
		}
		return
	}
	bad := false
	for {
		part, err := parts.NextPart()
		if errors.Is(err, io.EOF) {
			return
		}
		if part != nil {
			bad = false
			m.walk(part, err, plain, rich)
			continue
		}
		// The library gives the end of the bytes only as words.
		if err == nil || strings.HasSuffix(err.Error(), "EOF") {
			m.lose(lostEnd)
			return
		}
		// Headers that don't read. Asked again, it goes on a line at a time, to the next part.
		if !bad {
			m.lose(lostPart)
		}
		bad = true
	}
}

// leaf reads a part with none in it: words, or a file.
func (m *Message) leaf(e *message.Entity, problem error, plain, rich *strings.Builder) {
	kind, params, _ := e.Header.ContentType()
	disposition, with, _ := e.Header.ContentDisposition()
	name := with["filename"]
	if name == "" {
		name = params["name"]
	}
	attached := disposition == "attachment" || disposition != "inline" && !strings.HasPrefix(kind, "text/")
	encoded := message.IsUnknownEncoding(problem)
	if attached || name != "" || kind != "text/plain" && kind != "text/html" {
		a, whole := readFile(name, kind, e.Header.Get("Content-Id"), e.Body)
		switch {
		case encoded || !whole && len(a.Data) == 0:
			m.lose("Not kept, as it could not be read: " + shownName(a.Name))
			return
		case !whole:
			m.lose("Damaged, and kept as far as it could be read: " + shownName(a.Name))
		}
		m.keep(a)
		return
	}
	switch {
	case encoded:
		m.lose(lostWords)
	case message.IsUnknownCharset(problem):
		m.lose(lostLetters)
	}
	to, limit := plain, int64(maxPlainRead)
	if kind == "text/html" {
		to, limit = rich, maxHTMLRead
	}
	all, err := readText(to, e.Body, limit, kind == "text/plain" && strings.EqualFold(params["format"], "flowed"))
	switch {
	case errors.Is(err, io.ErrUnexpectedEOF):
		m.lose(lostEnd)
	case err != nil:
		m.lose(lostWords)
	}
	if !all {
		m.lose(lostRest)
	}
}

// keep holds on to a file, up to the number kept.
func (m *Message) keep(a Attachment) {
	if len(m.Attachments) == maxFiles {
		m.MoreFiles++
		return
	}
	m.Attachments = append(m.Attachments, a)
}

// readText adds a part's text, up to limit for all of them together, and says whether that was
// all of it.
func readText(to *strings.Builder, r io.Reader, limit int64, flowed bool) (all bool, err error) {
	room := max(0, limit-int64(to.Len()))
	body, err := io.ReadAll(io.LimitReader(r, room+1))
	if all = int64(len(body)) <= room; !all {
		body = bytes.ToValidUTF8(body[:room], nil)
	}
	if len(body) == 0 {
		return all, err
	}
	if to.Len() > 0 {
		to.WriteString("\n\n")
	}
	if flowed {
		to.WriteString(unflow(string(body)))
	} else {
		to.Write(body)
	}
	return all, err
}

// unflow puts together the lines that a mail program broke only to keep them short, which
// end in a space (RFC 3676).
func unflow(text string) string {
	var b strings.Builder
	for _, line := range strings.SplitAfter(strings.ReplaceAll(text, "\r\n", "\n"), "\n") {
		line = strings.TrimPrefix(line, " ")
		if body, ok := strings.CutSuffix(line, " \n"); ok && body != "--" {
			b.WriteString(body + " ")
			continue
		}
		b.WriteString(line)
	}
	return b.String()
}

// readFile reads a file, keeping its size only if too large to keep, and says whether all of
// it could be read. A file's name comes from whoever sent it, so it is cleaned where it is
// stored.
func readFile(name, kind, id string, r io.Reader) (Attachment, bool) {
	a := Attachment{Name: clean(name), Type: kind, ID: strings.Trim(strings.TrimSpace(clean(id)), "<>")}
	if a.Name == "" {
		if a.Name = "file"; kind == "message/rfc822" {
			a.Name = "message.eml"
		}
	}
	data, err := io.ReadAll(io.LimitReader(r, maxFile+1))
	if len(data) > maxFile {
		n, _ := io.Copy(io.Discard, r)
		a.Size = int64(len(data)) + n
		return a, true
	}
	a.Data = data
	return a, err == nil
}

// Automatic says the mail is a machine's answer to other mail, such as that someone is
// away. Other mail that a machine sent, such as a receipt, is as good as any from an address
// the person allows.
func (m *Message) Automatic() bool {
	h := m.header
	if v := strings.ToLower(strings.TrimSpace(h.Get("Auto-Submitted"))); strings.HasPrefix(v, "auto-replied") {
		return true
	}
	return strings.EqualFold(strings.TrimSpace(h.Get("Precedence")), "auto_reply") || h.Get("X-Autoreply") != "" || h.Get("X-Autorespond") != ""
}

// Spam says the mailbox's provider or a filter before it called this spam.
func (m *Message) Spam() bool {
	h := m.header
	return strings.EqualFold(strings.TrimSpace(h.Get("X-Spam-Flag")), "yes") ||
		strings.HasPrefix(strings.ToLower(strings.TrimSpace(h.Get("X-Spam-Status"))), "yes")
}

// Forged says the mail didn't prove it comes from its From address's domain,
// as the server that received it saw it (receivedChecks). Only the server's
// first Authentication-Results header can show that it does; others it wrote
// with the same authserv-id, above the next Received header, only ever count
// against it (a failure, or a result that disagrees with another), since a
// sender can write such a header just below the first one. Anything below
// that Received, or with another id, is left out. Results that don't read,
// or that disagree about SPF or DMARC, fail. DMARC decides where it ran
// (Microsoft 365's bestguesspass is its pass for a domain without a DMARC
// record): a fail anywhere is forged, and a pass counts only for the domain
// of the From address read here (its header.from), since a server that read
// another From checked another domain. Without a DMARC result, the mail
// needs what DMARC would have wanted: SPF passing for an envelope sender at
// the From address's organizational domain, or a DKIM signature of that
// domain that passed. SPF on its own says nothing, since the sender chooses
// the envelope sender, and anyone can sign with a domain of their own. So a
// header with none of the three, or that says "none", proves nothing, and
// the mail is turned away. With no such header at all the server writes
// none, and the mail passes: turning it away would keep nobody out, since
// behind such a server a sender's own header is the one read, so there the
// secret address is the only gate (docs/hosting.md).
func (m *Message) Forged() bool {
	top, below, ok := m.receivedChecks()
	if !ok {
		return true
	}
	top, below = senderChecks(top), senderChecks(below)
	if len(top)+len(below) == 0 {
		return m.header.Has("Authentication-Results")
	}
	// One message has one envelope sender and one DMARC answer; DKIM has a
	// result for each signature.
	all := append(slices.Clone(top), below...)
	if !agree(all, "spf", "smtp.mailfrom") || !agree(all, "dmarc", "header.from") {
		return true
	}
	checks := top
	for _, c := range below {
		if failed(c.result) {
			checks = append(checks, c)
		}
	}
	_, domain, _ := strings.Cut(m.From, "@")
	if i := slices.IndexFunc(checks, func(c authCheck) bool { return c.method == "dmarc" }); i >= 0 {
		switch dmarc := checks[i]; dmarc.result {
		case "fail":
			return true
		case "pass", "bestguesspass":
			from := dmarc.props["header.from"]
			d := domainOf(from, strings.Contains(from, "@"))
			return d == "" || !aligned(d, domain)
		}
	}
	return !mailedFrom(checks, domain) && !signedBy(checks, domain)
}

// senderChecks are the results that say who sent the mail: SPF for the
// envelope sender (SPF for the HELO name says nothing of it), DKIM and
// DMARC.
func senderChecks(all []authCheck) []authCheck {
	var checks []authCheck
	for _, c := range all {
		switch c.method {
		case "spf":
			if _, ok := c.props["smtp.mailfrom"]; ok || c.props["smtp.helo"] == "" {
				checks = append(checks, c)
			}
		case "dkim", "dmarc":
			checks = append(checks, c)
		}
	}
	return checks
}

// failed says a result is a failure, which counts against the mail from
// any of the receiving server's headers.
func failed(result string) bool {
	switch result {
	case "fail", "softfail", "temperror", "permerror":
		return true
	}
	return false
}

// agree says every result of a method is the same, with the same value of
// a property.
func agree(checks []authCheck, method, prop string) bool {
	var first *authCheck
	for i, c := range checks {
		if c.method != method {
			continue
		}
		if first == nil {
			first = &checks[i]
			continue
		}
		if c.result != first.result || c.props[prop] != first.props[prop] {
			return false
		}
	}
	return true
}

var plainDomain = regexp.MustCompile(`^[a-z0-9.-]+$`)

// domainOf is the domain a property's value names: the whole value, or
// with after set, what follows its last @ (an address, or @domain). It must
// be a plain domain, letters, digits, dots and hyphens, or it is "".
func domainOf(value string, after bool) string {
	if after {
		at := strings.LastIndexByte(value, '@')
		if at < 0 {
			return ""
		}
		value = value[at+1:]
	}
	if !plainDomain.MatchString(value) {
		return ""
	}
	return value
}

// mailedFrom says SPF passed for an envelope sender at the domain's
// organizational domain (every SPF result is the same, as Forged checks).
// Gmail gives smtp.mailfrom as the whole address, Microsoft 365 the domain.
func mailedFrom(checks []authCheck, domain string) bool {
	for _, c := range checks {
		if c.method != "spf" {
			continue
		}
		from := c.props["smtp.mailfrom"]
		d := domainOf(from, strings.Contains(from, "@"))
		return c.result == "pass" && d != "" && aligned(d, domain)
	}
	return false
}

// signedBy says a DKIM signature passed for the domain's organizational
// domain: its header.d, or where there is none, the domain of its header.i,
// which Gmail gives instead (an address at that domain or one of its
// subdomains).
func signedBy(checks []authCheck, domain string) bool {
	for _, c := range checks {
		if c.method != "dkim" || c.result != "pass" {
			continue
		}
		var d string
		if v, ok := c.props["header.d"]; ok {
			d = domainOf(v, false)
		} else {
			d = domainOf(c.props["header.i"], true)
		}
		if d != "" && aligned(d, domain) {
			return true
		}
	}
	return false
}

// aligned says two domains are one, or share their organizational domain (the
// one under a public suffix, such as example.co.uk for mail.example.co.uk):
// DMARC's relaxed alignment.
func aligned(a, b string) bool {
	a, b = strings.TrimSuffix(strings.ToLower(a), "."), strings.TrimSuffix(strings.ToLower(b), ".")
	if a == "" || b == "" {
		return false
	}
	if a == b {
		return true
	}
	orgA, errA := publicsuffix.EffectiveTLDPlusOne(a)
	orgB, errB := publicsuffix.EffectiveTLDPlusOne(b)
	return errA == nil && errB == nil && orgA == orgB
}

// routeHeaders are where a recipient's address can be found, what the servers on
// the way said first: mail sent by Bcc names it only there, and its To may name
// someone else's address entirely.
var routeHeaders = []string{"Delivered-To", "X-Original-To", "Envelope-To", "X-Envelope-To", "X-Forwarded-To", "To", "Cc", "Bcc", "Resent-To", "Received"}

// maxTokens is how many people's addresses one message is taken for.
const maxTokens = 5

// RecipientsMatching finds the tokens a message is addressed to, in the order of
// routeHeaders, each once.
func (m *Message) RecipientsMatching(pattern *regexp.Regexp) []string {
	var out []string
	for _, name := range routeHeaders {
		fields := m.header.FieldsByKey(name)
		for fields.Next() {
			for _, found := range pattern.FindAllStringSubmatch(fields.Value(), maxTokens) {
				token := strings.ToLower(found[1])
				if len(out) < maxTokens && !slices.Contains(out, token) {
					out = append(out, token)
				}
			}
		}
	}
	return out
}

// parseHeaders reads the headers of a message of size bytes, however much of
// them was fetched. A header cut off where the limit fell is dropped.
func parseHeaders(raw []byte, size int64) (*Message, error) {
	if i := bytes.Index(raw, []byte("\r\n\r\n")); i >= 0 {
		raw = raw[:i]
	} else if i := bytes.Index(raw, []byte("\n\n")); i >= 0 {
		raw = raw[:i]
	} else if i := bytes.LastIndexByte(raw, '\n'); i >= 0 && len(raw) >= maxHeaderRead {
		raw = raw[:i]
	}
	// Without its parts, a multipart message's headers read as an empty message.
	raw = bytes.TrimRight(raw, "\r\n")
	m, err := Parse(io.MultiReader(bytes.NewReader(raw), strings.NewReader("\r\n\r\n")))
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256(raw)
	m.raw = hex.EncodeToString(sum[:])
	m.Size = size
	m.TooLarge = size > maxMessage
	m.Text, m.HTML = "", ""
	m.Attachments, m.Lost = nil, nil
	return m, nil
}

// titleOf is a note's title for a message: its subject, without what forwarding and
// replying put before it. Without one it has none, and is called by its first words.
func titleOf(m *Message) string {
	title := strings.Join(strings.Fields(m.Subject), " ")
	for {
		cut := replyPrefix.ReplaceAllString(title, "")
		if cut == title {
			break
		}
		title = cut
	}
	if utf8.RuneCountInString(title) > maxTitle {
		title = strings.TrimSpace(string([]rune(title)[:maxTitle]))
	}
	return title
}

var replyPrefix = regexp.MustCompile(`(?i)^\s*(fwd?|re)\s*:\s*`)
