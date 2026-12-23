package notify_test

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/notify"
)

// A subnotebook that changes hands is told to whose it was and whose it is, in the
// app and by email, and not to whoever did it.
func TestSubnotebookHandedOver(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		w.sync.SetHandOverNotice(notify.SubnotebookHandedOver)
		before := map[string][]string{"owner": w.inbox("owner"), "member": w.inbox("member"), "guest": w.inbox("guest")}

		// The notice waits in the queue from the real now, a moment after the
		// world's.
		tell := func() {
			t.Helper()
			w.clock = time.Now().Add(time.Second)
			w.run()
		}

		// Its owner gives it to a member.
		must(t, w.sync.HandOver(w.ctx, w.users["owner"], w.ws, w.subnotebook, w.users["member"]))
		tell()
		want(t, w.inbox("owner"), before["owner"]...)
		want(t, w.inbox("member"), append([]string{"subnotebook_owner: Shawn made you the owner of Home"}, before["member"]...)...)

		// The command does, which is nobody in the notebook.
		must(t, w.sync.HandOverAsServer(w.ctx, w.subnotebook, w.users["owner"]))
		tell()
		want(t, w.inbox("owner"), append([]string{"subnotebook_owner: You are now the owner of Home"}, before["owner"]...)...)
		want(t, w.inbox("member"), append([]string{"subnotebook_owner: Your subnotebook Home now belongs to Shawn", "subnotebook_owner: Shawn made you the owner of Home"}, before["member"]...)...)
		want(t, w.inbox("guest"), before["guest"]...)

		// Who is no longer there is told of nothing, and that stops nobody else.
		must(t, w.sync.HandOverAsServer(w.ctx, w.subnotebook, w.users["member"]))
		tell()
		had, others := w.stored("member"), w.stored("owner")
		_, err := d.ExecContext(w.ctx, "UPDATE users SET deleted_at = updated_at WHERE id = '"+w.users["member"]+"'")
		must(t, err)
		must(t, w.sync.HandOverAsServer(w.ctx, w.subnotebook, w.users["owner"]))
		tell()
		if w.stored("member") != had || w.stored("owner") != others+1 {
			t.Fatalf("the member, who is gone, went from %d to %d, and the owner from %d to %d", had, w.stored("member"), others, w.stored("owner"))
		}
		if err := w.sync.HandOverAsServer(w.ctx, uuid.NewString(), w.users["owner"]); err == nil {
			t.Fatal("a subnotebook that is not there was handed over")
		}
	})
}
