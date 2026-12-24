package inbound

import (
	"strings"
	"testing"
)

func parse(t *testing.T, raw string) *Message {
	t.Helper()
	m, err := Parse(strings.NewReader(strings.ReplaceAll(raw, "\n", "\r\n")))
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func TestTwoSendersIsNoSender(t *testing.T) {
	if m := parse(t, "From: a@example.com, b@example.com\n\nHello.\n"); m.From != "" {
		t.Fatalf("from %q", m.From)
	}
}

func TestWhatIsTakenForSpam(t *testing.T) {
	cases := map[string]bool{
		"X-Spam-Flag: YES":             true,
		"X-Spam-Status: Yes, score=9":  true,
		"X-Spam-Status: No, score=0.1": false,
	}
	for header, want := range cases {
		if got := parse(t, "From: a@example.com\n"+header+"\n\nHi\n").Spam(); got != want {
			t.Errorf("%s: %v", header, got)
		}
	}
}

func TestSenderChecksTrustOnlyTheReceivingServer(t *testing.T) {
	cases := []struct {
		name, headers string
		want          bool
	}{
		{"none", "", false},
		{"pass", "Authentication-Results: mx.example; spf=pass; dkim=pass; dmarc=pass header.from=example.com\n", false},
		{"dmarc failed", "Authentication-Results: mx.example; dmarc=fail\n", true},
		{"spf failed alone", "Authentication-Results: mx.example; spf=fail\n", true},
		// A forward fails SPF and keeps its signature.
		{"spf failed, signed", "Authentication-Results: mx.example; spf=fail; dkim=pass header.d=example.com\n", false},
		{"spf failed, signed by a subdomain", "Authentication-Results: mx.example; spf=fail; dkim=pass header.d=mail.example.com\n", false},
		// Anyone can sign with a domain of their own.
		{"spf failed, signed by someone else", "Authentication-Results: mx.example; spf=fail; dkim=pass header.d=evil.example\n", true},
		{"spf failed, a signature naming no domain", "Authentication-Results: mx.example; spf=fail; dkim=pass\n", true},
		{"spf softfailed alone", "Authentication-Results: mx.example; spf=softfail; dmarc=none\n", true},
		{"dmarc passed", "Authentication-Results: mx.example; spf=softfail; dmarc=pass header.from=example.com\n", false},
		// The receiving server's comes first, whatever the sender added below it.
		{"a sender's claim below", "Authentication-Results: mx.example; dmarc=fail\nAuthentication-Results: me; dmarc=pass header.from=example.com\n", true},
		// The server may write its results in more than one header, under
		// its own authserv-id, with something else on top.
		{"bimi on top, dmarc failed below", "Authentication-Results: mx.example; bimi=skipped\nAuthentication-Results: mx.example; dmarc=fail header.from=example.com\n", true},
		{"arc on top, dmarc failed below", "Authentication-Results: mx.example; arc=none\nAuthentication-Results: mx.example; spf=pass smtp.mailfrom=example.com; dmarc=fail header.from=example.com\n", true},
		// A pass counts only from the first header: one below it may be a
		// sender's, so a server that writes its pass only in a later header
		// is refused.
		{"a real server's pass only in a lower header is refused", "Authentication-Results: mx.example; bimi=skipped\nAuthentication-Results: mx.example; spf=pass smtp.mailfrom=example.com; dmarc=pass header.from=example.com\n", true},
		{"a sender's dkim pass right below, no DMARC", "Authentication-Results: mx.example; spf=pass smtp.mailfrom=x@evil.example\nAuthentication-Results: mx.example; dkim=pass header.d=example.com\n", true},
		{"a sender's dmarc pass right below, no DMARC", "Authentication-Results: mx.example; spf=pass smtp.mailfrom=x@evil.example\nAuthentication-Results: mx.example; dmarc=pass header.from=example.com\n", true},
		{"a pass on top, a softfail below for the same sender", "Authentication-Results: mx.example; spf=pass smtp.mailfrom=a@example.com\nAuthentication-Results: mx.example; spf=softfail smtp.mailfrom=a@example.com\n", true},
		{"a pass on top, a signature's temperror below", "Authentication-Results: mx.example; spf=pass smtp.mailfrom=a@example.com\nAuthentication-Results: mx.example; dkim=temperror header.d=example.com\n", false},
		{"a pass on top, another sender's pass below", "Authentication-Results: mx.example; spf=pass smtp.mailfrom=a@example.com\nAuthentication-Results: mx.example; spf=pass smtp.mailfrom=x@evil.example\n", true},
		{"no DMARC, spf for someone else below", "Authentication-Results: mx.example; bimi=skipped\nAuthentication-Results: mx.example; spf=pass smtp.mailfrom=evil.example; dmarc=none header.from=example.com\n", true},
		{"a dmarc fail anywhere of the server's", "Authentication-Results: mx.example; dmarc=pass header.from=example.com\nAuthentication-Results: mx.example; dmarc=fail header.from=example.com\n", true},
		{"the server's own, disagreeing", "Authentication-Results: mx.example; dmarc=none header.from=example.com; spf=pass smtp.mailfrom=evil.example\nAuthentication-Results: mx.example; dmarc=pass header.from=example.com\n", true},
		{"the server's own, not reading", "Authentication-Results: mx.example; dmarc=pass header.from=example.com\nAuthentication-Results: mx.example; dmarc=pass (oops header.from=example.com\n", true},
		// Another id, or none, below the first is anyone's.
		{"another id below, failing", "Authentication-Results: mx.example; dmarc=pass header.from=example.com\nAuthentication-Results: other.example; dmarc=fail\n", false},
		{"another id below, not reading", "Authentication-Results: mx.example; dmarc=pass header.from=example.com\nAuthentication-Results: other.example; dmarc=pass (oops\n", false},
		{"no id below a server's", "Authentication-Results: mx.example; spf=pass smtp.mailfrom=evil.example; dmarc=none\nAuthentication-Results: dmarc=pass header.from=example.com\n", true},
		{"no id below one with none", "Authentication-Results: spf=pass smtp.mailfrom=evil.example; dmarc=none header.from=example.com\nAuthentication-Results: spf=pass smtp.mailfrom=example.com; dmarc=pass header.from=example.com\n", true},
		{"a top header that doesn't read", "Authentication-Results: mx.example; dmarc=pass header.from=example.com (\n", true},
		// Only what the server wrote at the same time: its headers above the
		// next Received header. Below it, the same id is an earlier hop's or
		// the sender's.
		{"a sender's claim of the same id below a Received", "Authentication-Results: mx.example; spf=pass smtp.mailfrom=x@evil.example\nReceived: from evil.example by mx.example\nAuthentication-Results: mx.example; dkim=pass header.d=example.com\n", true},
		{"a sender's failure of the same id below a Received", "Authentication-Results: mx.example; spf=pass smtp.mailfrom=a@example.com; dmarc=pass header.from=example.com\nReceived: from mail.example.com by mx.example\nAuthentication-Results: mx.example; dmarc=fail header.from=example.com\n", false},
		{"a milter's headers above the server's Received", "Authentication-Results: mx.example; bimi=skipped\nAuthentication-Results: mx.example; dmarc=fail header.from=example.com\nReceived: from evil.example by mx.example\nAuthentication-Results: mx.example; dmarc=pass header.from=example.com\n", true},
		{"the server's Received above its headers", "Received: by mx.example with LMTP\nAuthentication-Results: mx.example; spf=pass smtp.mailfrom=a@example.com; dmarc=pass header.from=example.com\nAuthentication-Results: mx.example; arc=none\nReceived: from mail.example.com by mx.example\n", false},
		{"the server's Received above its headers, a failure below", "Received: by mx.example with LMTP\nAuthentication-Results: mx.example; spf=pass smtp.mailfrom=a@example.com; dmarc=pass header.from=example.com\nAuthentication-Results: mx.example; dmarc=fail header.from=example.com\nReceived: from mail.example.com by mx.example\n", true},
		// Gmail forwarding to Gmail: the first account's results come with it.
		{"forwarded from one Gmail account to another", "Received: by 2002:a05:7300:1234 with SMTP id abc;\n        Tue, 8 Dec 2026 10:00:01 -0800 (PST)\nReceived: from mail-sor-f41.google.com (mail-sor-f41.google.com. [209.85.220.41])\n        by mx.google.com with SMTPS id def\nAuthentication-Results: mx.google.com;\n       dkim=pass header.i=@example.com header.s=s1 header.b=Xq3+aB/c;\n       spf=pass (google.com: domain of first+caf_=second=gmail.com@gmail.com designates 209.85.220.41 as permitted sender) smtp.mailfrom=first+caf_=second=gmail.com@gmail.com;\n       dmarc=pass (p=NONE sp=NONE dis=NONE) header.from=example.com\nReceived: by 2002:a05:7300:5678 with SMTP id ghi;\n        Tue, 8 Dec 2026 10:00:00 -0800 (PST)\nReceived: from mail.example.com (mail.example.com. [198.51.100.7])\n        by mx.google.com with ESMTPS id jkl\nAuthentication-Results: mx.google.com;\n       dkim=pass header.i=@example.com header.s=s1 header.b=Xq3+aB/c;\n       spf=pass (google.com: domain of a@example.com designates 198.51.100.7 as permitted sender) smtp.mailfrom=a@example.com;\n       dmarc=pass (p=NONE sp=NONE dis=NONE) header.from=example.com\n", false},
		{"forwarded, the forwarding account's failing", "Received: from mail-sor-f41.google.com by mx.google.com with SMTPS id def\nAuthentication-Results: mx.google.com; dmarc=fail (p=REJECT) header.from=example.com\nReceived: by 2002:a05:7300:5678 with SMTP id ghi\nAuthentication-Results: mx.google.com; dmarc=pass header.from=example.com\n", true},
	}
	for _, c := range cases {
		if got := parse(t, "From: a@example.com\n"+c.headers+"\nHi\n").Forged(); got != c.want {
			t.Errorf("%s: %v", c.name, got)
		}
	}
}

func TestSenderChecksWantAnAlignedPass(t *testing.T) {
	cases := []struct {
		name, results string
		want          bool
	}{
		// Microsoft 365.
		{"365: dmarc passed", "spf=pass (sender IP is 209.85.128.41)\n smtp.mailfrom=example.com; dkim=pass (signature was verified)\n header.d=example.com;dmarc=pass action=none\n header.from=example.com;compauth=pass reason=100", false},
		{"365: no DMARC record, but it would have passed", "spf=pass (sender IP is 209.85.128.41)\n smtp.mailfrom=example.com; dkim=none (message not signed)\n header.d=none;dmarc=bestguesspass action=none\n header.from=example.com;compauth=pass reason=109", false},
		{"365: no DMARC, SPF for the sender's own domain", "spf=pass (sender IP is 203.0.113.9)\n smtp.mailfrom=evil.example; dkim=none (message not signed)\n header.d=none;dmarc=none action=none header.from=example.com;compauth=fail\n reason=001", true},
		{"365: no DMARC, no SPF record", "spf=none (sender IP is 203.0.113.9)\n smtp.mailfrom=example.com; dkim=none (message not signed)\n header.d=none;dmarc=none action=none header.from=example.com;compauth=fail\n reason=001", true},
		{"365: no DMARC, SPF aligned with a subdomain", "spf=pass (sender IP is 198.2.180.1)\n smtp.mailfrom=bounce.example.com; dkim=none (message not signed)\n header.d=none;dmarc=none action=none header.from=example.com;compauth=pass\n reason=102", false},
		{"365: no DMARC, signed by the domain", "spf=softfail (sender IP is 203.0.113.9)\n smtp.mailfrom=forwarder.example; dkim=pass (signature was verified)\n header.d=example.com;dmarc=none action=none header.from=example.com;compauth=pass\n reason=101", false},
		{"365: no DMARC, signed by someone else", "spf=pass (sender IP is 203.0.113.9)\n smtp.mailfrom=evil.example; dkim=pass (signature was verified)\n header.d=evil.example;dmarc=none action=none header.from=example.com;compauth=fail\n reason=001", true},
		{"365: dmarc failed", "spf=fail (sender IP is 203.0.113.9)\n smtp.mailfrom=example.com; dkim=none (message not signed)\n header.d=none;dmarc=fail action=oreject header.from=example.com;compauth=fail\n reason=000", true},
		// Gmail.
		{"gmail: dmarc passed", "mx.google.com;\n       dkim=pass header.i=@example.com header.s=s1 header.b=Xq3+aB/c;\n       spf=pass (google.com: domain of bounce@em.example.com designates 198.2.180.1 as permitted sender) smtp.mailfrom=bounce@em.example.com;\n       dmarc=pass (p=NONE sp=NONE dis=NONE) header.from=example.com", false},
		{"gmail: no DMARC, signed by the domain", "mx.google.com;\n       dkim=pass header.i=@example.com header.s=s1 header.b=Xq3+aB/c;\n       spf=softfail (google.com: domain of transitioning a@forwarder.example does not designate 203.0.113.9 as permitted sender) smtp.mailfrom=a@forwarder.example", false},
		{"gmail: no DMARC, signed by a subdomain's address", "mx.google.com;\n       dkim=pass header.i=@mail.example.com header.s=s1 header.b=Xq3+aB/c;\n       spf=neutral (google.com: 203.0.113.9 is neither permitted nor denied by best guess record for domain of a@other.example) smtp.mailfrom=a@other.example", false},
		{"gmail: no DMARC, SPF aligned", "mx.google.com;\n       spf=pass (google.com: domain of a@example.com designates 198.51.100.7 as permitted sender) smtp.mailfrom=a@example.com", false},
		{"gmail: no DMARC, SPF for the sender's own domain", "mx.google.com;\n       spf=pass (google.com: domain of x@evil.example designates 203.0.113.9 as permitted sender) smtp.mailfrom=x@evil.example", true},
		{"gmail: no DMARC, signed by someone else", "mx.google.com;\n       dkim=pass header.i=@evil.example header.s=s1 header.b=Xq3+aB/c;\n       spf=pass (google.com: domain of x@evil.example designates 203.0.113.9 as permitted sender) smtp.mailfrom=x@evil.example", true},
		{"gmail: no DMARC, no SPF record", "mx.google.com;\n       spf=none (google.com: example.com does not designate permitted sender hosts) smtp.mailfrom=a@example.com", true},
		// Alignment is by organizational domain, not by text.
		{"a sibling subdomain", "mx; spf=pass smtp.mailfrom=bounce.example.com; dkim=pass header.d=news.example.com", false},
		{"a domain ending the same way", "mx; spf=pass smtp.mailfrom=notexample.com; dkim=pass header.d=badexample.com", true},
		{"only a public suffix in common", "mx; dkim=pass header.d=co.uk", true},
		{"a failed signature of the domain", "mx; spf=pass smtp.mailfrom=evil.example; dkim=fail (bad signature) header.d=example.com", true},
		{"spf's domain in a quoted address", `mx; spf=pass smtp.mailfrom="a@example.com"@evil.example`, true},
		{"spf's domain in a comment", "mx; spf=pass (smtp.mailfrom=example.com) smtp.mailfrom=evil.example", true},
		{"the first spf result counts", "mx; spf=pass smtp.mailfrom=evil.example; spf=pass smtp.mailfrom=example.com", true},
		// A server that checked nothing proves nothing.
		{"no checks named", "mx.example; none", true},
		{"no check of the sender", "mx.example; iprev=pass; arc=none", true},
	}
	for _, c := range cases {
		if got := parse(t, "From: a@example.com\nAuthentication-Results: "+c.results+"\n\nHi\n").Forged(); got != c.want {
			t.Errorf("%s: %v", c.name, got)
		}
	}
	// Under a public suffix of more than one label.
	uk := "mx; spf=pass smtp.mailfrom=bounce.shop.co.uk; dkim=none"
	if parse(t, "From: a@mail.shop.co.uk\nAuthentication-Results: "+uk+"\n\nHi\n").Forged() {
		t.Error("shop.co.uk: refused")
	}
	if !parse(t, "From: a@other.co.uk\nAuthentication-Results: "+uk+"\n\nHi\n").Forged() {
		t.Error("another .co.uk: passed")
	}
}

func TestSenderChecksReadWholeTokens(t *testing.T) {
	cases := []struct {
		name, results string
		want          bool
	}{
		{"header.d inside header.i's value", "mx.google.com; dkim=pass header.i=header.d=example.com@evil.com header.s=s1; spf=pass smtp.mailfrom=x@evil.com", true},
		{"a check glued to an echoed local part", "mx; spf=pass smtp.mailfrom=x;dkim=pass_header.d=example.com@evil.example", true},
		{"a check after an echoed semicolon", "mx; spf=pass smtp.mailfrom=x;dkim=pass header.d=example.com@evil.example", true},
		{"a DMARC pass after an echoed semicolon", "mx; spf=pass smtp.mailfrom=x;dmarc=pass@evil.example; dmarc=fail", true},
		{"a domain with a quote after it", `mx; spf=pass smtp.mailfrom=evil.example; dkim=pass header.d=example.com"`, true},
		{"an envelope domain with more after it", "mx; spf=pass smtp.mailfrom=example.com@evil.example", true},
		// What servers really write still reads.
		{"spaces around the equals signs", "mx; dkim = pass header.d = example.com", false},
		{"a comment inside a comment", "mx; spf=pass (a (nested) comment) smtp.mailfrom=example.com", false},
		{"an envelope address", "mx; spf=pass smtp.mailfrom=bounce@example.com", false},
	}
	for _, c := range cases {
		if got := parse(t, "From: a@example.com\nAuthentication-Results: "+c.results+"\n\nHi\n").Forged(); got != c.want {
			t.Errorf("%s: %v", c.name, got)
		}
	}
}

const token = "abcdefghijklmnopqrstuvwxyz"

func TestSenderChecksReadOnlyWhereACheckBegins(t *testing.T) {
	cases := []struct {
		name, results string
		want          bool
	}{
		{"a sender's words in quotes", `mx; spf=fail smtp.mailfrom="dkim=pass"@evil.example`, true},
		{"a sender's words after a semicolon in quotes", `mx; spf=fail smtp.mailfrom="x;dkim=pass"@evil.example`, true},
		{"in a comment", `mx; spf=fail (dkim=pass); dmarc=none`, true},
		{"a real signature", `mx; spf=fail smtp.mailfrom=a@example.com; dkim=pass header.d=example.com`, false},
		{"a signature's domain in quotes", `mx; spf=fail; dkim=pass header.i="x header.d=example.com" header.d=evil.example`, true},
		{"upper case", `mx; DMARC=FAIL`, true},
		{"the first result of a check counts", `mx; dmarc=fail; dmarc=pass`, true},
	}
	for _, c := range cases {
		if got := parse(t, "From: a@example.com\nAuthentication-Results: "+c.results+"\n\nHi\n").Forged(); got != c.want {
			t.Errorf("%s: %v", c.name, got)
		}
	}
}

func TestSenderChecksReadTheHeaderWhole(t *testing.T) {
	cases := []struct {
		name, results string
		want          bool
	}{
		// Gmail's shape, the envelope sender "x);dmarc=pass header.from=example.com;(y"@evil.example.
		{"a pass let out of a comment", `mx.google.com; spf=pass (google.com: domain of "x);dmarc=pass header.from=example.com;(y"@evil.example designates 203.0.113.9 as permitted sender) smtp.mailfrom="x);dmarc=pass header.from=example.com;(y"@evil.example; dmarc=fail (p=REJECT sp=REJECT dis=REJECT) header.from=example.com`, true},
		{"the same, made to read", `mx.google.com; spf=pass (google.com: domain of "x);dmarc=pass header.from=example.com;spf=pass (y"@evil.example designates 203.0.113.9 as permitted sender) smtp.mailfrom="x);dmarc=pass header.from=example.com;spf=pass (y"@evil.example; dmarc=fail (p=REJECT sp=REJECT dis=REJECT) header.from=example.com`, true},
		{"the same, against no DMARC record", `mx.google.com; spf=pass (google.com: domain of "x);dmarc=pass header.from=example.com;spf=pass (y"@evil.example designates 203.0.113.9 as permitted sender) smtp.mailfrom="x);dmarc=pass header.from=example.com;spf=pass (y"@evil.example`, true},
		// An envelope sender written in Gmail's comment and again as
		// smtp.mailfrom, made to turn the SPF result into one for the HELO
		// name (which is dropped), add a DMARC pass, and swallow the real
		// smtp.mailfrom as the value of a made-up property.
		{"a HELO result and a pass let out of a comment", gmailSPF(`"x) smtp.helo=a;dmarc=pass header.from=example.com x=(y"@evil.example`), true},
		{"the same, before Gmail's DMARC failure", gmailSPF(`"x) smtp.helo=a;dmarc=pass header.from=example.com x=(y"@evil.example`) + "; dmarc=fail (p=REJECT sp=REJECT dis=REJECT) header.from=example.com", true},
		{"a HELO result alone, no semicolon", gmailSPF(`"x) smtp.helo=a x=(y"@evil.example`), true},
		{"a HELO result, swallowed by a dotted name", gmailSPF(`"x) smtp.helo=a policy.x=(y"@evil.example`), true},
		{"a HELO result, swallowed by reason", gmailSPF(`"x) smtp.helo=a reason=(y"@evil.example`), true},
		{"an aligned smtp.mailfrom ahead of the real one", gmailSPF(`"x) smtp.mailfrom=example.com (y"@evil.example`), true},
		{"a pass inside nested comments", gmailSPF(`"x) smtp.helo=a;dmarc=pass header.from=example.com (y("@evil.example`), true},
		{"a signature let out with an escaped quote", gmailSPF(`"x\") smtp.helo=a;dkim=pass header.d=example.com x=(y"@evil.example`), true},
		// Each shape alone.
		{"a semicolon in a comment", "mx; spf=pass (a;b) smtp.mailfrom=example.com", true},
		{"a semicolon in a quoted string", `mx; dkim=pass reason="a;b" header.d=example.com`, true},
		{"a quote left alone in a comment", `mx; spf=pass (domain of "x) smtp.mailfrom=example.com`, true},
		{"a property named twice", "mx; spf=pass smtp.mailfrom=example.com smtp.mailfrom=evil.example", true},
		{"a made-up word after a comment", "mx; dkim=pass (x) foo=bar header.d=example.com", true},
		{"a value after a comment", "mx; dkim=pass header.d=(x)example.com", true},
		// What servers write still reads.
		{"gmail, a quoted local part with parentheses", gmailSPF(`"a (work)"@example.com`), false},
		{"a reason after a comment", "mx; dkim=pass (x) reason=good header.d=example.com", false},
		{"365's action after a comment", "dmarc=pass (x) action=none header.from=example.com", false},
		// A pass counts only for the From address read here.
		{"a pass for another domain", "mx; dmarc=pass header.from=evil.example", true},
		{"a pass naming no domain", "mx; dmarc=pass", true},
		{"a best guess for another domain", "mx; dmarc=bestguesspass action=none header.from=evil.example", true},
		{"a pass for a subdomain", "mx; dmarc=pass header.from=mail.example.com", false},
		{"a pass for a quoted domain", `mx; dmarc=pass header.from="example.com"`, true},
		// Results that disagree.
		{"two DMARC answers", "mx; dmarc=pass header.from=example.com; dmarc=none header.from=example.com", true},
		{"a DMARC pass for two domains", "mx; dmarc=pass header.from=example.com; dmarc=pass header.from=evil.example", true},
		{"two SPF answers", "mx; spf=fail smtp.mailfrom=example.com; spf=pass smtp.mailfrom=example.com", true},
		{"SPF for two senders", "mx; spf=pass smtp.mailfrom=example.com; spf=pass smtp.mailfrom=evil.example", true},
		{"a signature failing beside one passing", "mx; dkim=fail header.d=other.example; dkim=pass header.d=example.com", false},
		{"SPF for the HELO name beside the sender's", "mx; spf=none smtp.helo=mail.evil.example; spf=pass smtp.mailfrom=example.com", false},
		// What doesn't read.
		{"a comment left open", "mx; dmarc=pass header.from=example.com (oops", true},
		{"a quote left open", `mx; dmarc=pass header.from=example.com reason="oops`, true},
		{"a comment closed twice", "mx; dmarc=pass (p=none)) header.from=example.com", true},
		{"a word alone", "mx; dmarc=pass header.from=example.com junk", true},
		{"a property glued on", "mx; dmarc=pass\"x\" header.from=example.com", true},
		{"no method", "mx; =pass header.from=example.com", true},
		{"no result", "mx; dmarc= header.from=example.com", true},
		{"no equals", "mx; dmarc pass header.from=example.com", true},
		{"a property with no value mark", "mx; dmarc=pass header.from", true},
		{"no results", "mx", true},
		{"a control character", "mx; dmarc=pass header.from=example.com\x01", true},
		{"a backslash at the end", "mx; dmarc=pass (p=none\\", true},
		// What servers really write still reads.
		{"a version after the id", "mx.example 1; dmarc=pass header.from=example.com", false},
		{"a quoted id", `"mx example"; dmarc=pass header.from=example.com`, false},
		{"a method's version", "mx; dkim/1=pass header.d=example.com", false},
		{"a quoted reason", `mx; dkim=pass reason="good signature" header.d=example.com`, false},
		{"a quoted pair in a comment", `mx; dkim=pass (a \) inside) header.d=example.com`, false},
		{"a comment between property parts", "mx; dkim=pass header.d (the signer) = example.com", false},
		{"no checks, said so", "mx; none", true},
		{"365, ending in a semicolon", "spf=pass (sender IP is 209.85.128.41) smtp.mailfrom=example.com; dkim=pass (signature was verified) header.d=example.com;dmarc=pass action=none header.from=example.com;compauth=pass reason=100;", false},
		{"gmail, with arc and dara", "mx.google.com;\n       dkim=pass header.i=@example.com header.s=20230601 header.b=Xq3+aB/c;\n       arc=pass (i=1 spf=pass spfdomain=example.com dkim=pass dkdomain=example.com dmarc=pass fromdomain=example.com);\n       spf=pass (google.com: domain of a@example.com designates 198.51.100.7 as permitted sender) smtp.mailfrom=a@example.com;\n       dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=example.com;\n       dara=pass header.i=@example.com", false},
		{"rspamd", "mx.example;\n\tdkim=pass header.d=example.com header.s=sel header.b=AbCdEfGh;\n\tdmarc=pass (policy=none) header.from=example.com;\n\tspf=pass (mx.example: domain of a@example.com designates 198.51.100.7 as permitted sender) smtp.mailfrom=a@example.com", false},
	}
	for _, c := range cases {
		if got := parse(t, "From: a@example.com\nAuthentication-Results: "+c.results+"\n\nHi\n").Forged(); got != c.want {
			t.Errorf("%s: %v", c.name, got)
		}
	}
}

// gmailSPF is Gmail's SPF result for an envelope sender, which it writes
func gmailSPF(sender string) string {
	return "mx.google.com; spf=pass (google.com: domain of " + sender + " designates 203.0.113.9 as permitted sender) smtp.mailfrom=" + sender
}

func TestTwoFromHeadersIsNoSender(t *testing.T) {
	if m := parse(t, "From: listed@example.com\nFrom: other@example.org\n\nHi\n"); m.From != "" {
		t.Fatalf("from %q", m.From)
	}
}

func TestWhatIsTakenForAnAnswer(t *testing.T) {
	for header, want := range map[string]bool{
		"Auto-Submitted: auto-replied": true, "Precedence: auto_reply": true, "X-Autoreply: yes": true,
		"Auto-Submitted: auto-generated": false, "List-Id: <news.example.com>": false, "Auto-Submitted: no": false,
	} {
		if got := parse(t, "From: a@example.com\n"+header+"\n\nHi\n").Automatic(); got != want {
			t.Errorf("%s: %v", header, got)
		}
	}
}

func TestFindingAddresses(t *testing.T) {
	pattern := AddressPattern("preston+{token}@example.com")
	a, b := strings.Repeat("a", 26), strings.Repeat("b", 26)
	for raw, want := range map[string]string{
		"To: preston+" + a + "@example.com":                                                   a,
		"To: \"Notes\" <PRESTON+" + strings.ToUpper(a) + "@Example.com>":                      a,
		"To: preston+" + a + "@example.com, preston+" + b + "@example.com":                    a + b,
		"To: x@example.com\nDelivered-To: preston+" + a + "@example.com":                      a,
		"Delivered-To: preston+" + b + "@example.com\nTo: preston+" + a + "@example.com":      b + a,
		"To: preston+" + a + "a@example.com":                                                  "",
		"To: preston+" + a + "@example.com.evil.net":                                          "",
		"To: xpreston+" + a + "@example.com":                                                  "",
		"To: preston@example.com":                                                             "",
		"Subject: preston+" + a + "@example.com":                                              "",
		"Received: from x by y for <preston+" + a + "@example.com>; Tue, 3 Nov 2026 09:12:00": a,
	} {
		if got := strings.Join(parse(t, "From: a@example.com\n"+raw+"\n\nHi\n").RecipientsMatching(pattern), ""); got != want {
			t.Errorf("%q: %q", raw, got)
		}
	}
}

func TestANotesTitle(t *testing.T) {
	for subject, want := range map[string]string{
		"Fwd: RE: fw:  Roof   quote": "Roof quote", "": "", "Re:": "", "Regarding": "Regarding",
		strings.Repeat("é", 300): strings.Repeat("é", 200),
	} {
		if got := titleOf(&Message{Subject: subject}); got != want {
			t.Errorf("%q: %q", subject, got)
		}
	}
}

func TestLinesBrokenToKeepThemShort(t *testing.T) {
	if got := unflow("One line that \r\ngoes on.\r\nAnother.\r\n-- \r\nAnn\r\n"); got != "One line that goes on.\nAnother.\n-- \nAnn\n" {
		t.Errorf("%q", got)
	}
}
